import { callAiGenerate } from './aiClient';

export interface VerseTafsir {
  id: number; // Overall verse index from 1 to 6236
  surahName: string;
  surahNumber: number;
  verseNumber: number;
  page?: number; // Page in Madinah Mushaf (1 to 604)
  arabicText: string;
  tafsir: string;
  realLifeExample: string;
  tafsirEvidence?: string; // الدليل من التفسير الميسر المعتمد
  sources: string;
  quizQuestion: string;
  quizOptions: string[];
  correctOptionIndex: number;
  quizExplanation: string;
}

export interface QuizData {
  quizQuestion: string;
  quizOptions: string[];
  correctOptionIndex: number;
  quizExplanation: string;
  providerUsed?: string;
}

export const TOTAL_QURAN_VERSES = 6236;
export const TOTAL_MADINAH_PAGES = 604;
export const DAILY_GOAL_VERSES = 17;

/**
 * Generates an interactive quiz question on-demand using Gemini -> Groq -> OpenRouter 
 * with 5s delays between failed requests and up to 3 retry iterations.
 */
export async function generateQuizWithCascade(
  verseText: string,
  tafsirText: string,
  surahName: string,
  verseNumber: number,
  onStatusUpdate?: (status: string, providerName: string, iteration: number) => void
): Promise<{ success: boolean; quiz?: QuizData; error?: string }> {
  const googleKey = localStorage.getItem('GOOGLE_API_KEY') || '';
  const openRouterKey = localStorage.getItem('OPENROUTER_API_KEY') || '';
  const groqKey = localStorage.getItem('GROQ_API_KEY') || '';

  const prompt = `الآية الكريمة: ﴿ ${verseText} ﴾
السورة: ${surahName} - رقم الآية: ${verseNumber}
التفسير الميسر المعتمد: ${tafsirText}

قم بإعداد سؤال اختباري تفاعلي ذكي وعالي الجودة لقياس فهم واستيعاب المستفيد للآية والتفسير أعلاه.
المطلوب:
1) سؤال اختباري دقيق ومصاغ بلغة عربية فصيحة.
2) 4 خيارات إجابة متكاملة (خيار واحد صحيح بدقة و3 خيارات خطأ منطقية).
3) تحديد رقم الخيار الصحيح (من 0 إلى 3).
4) شرح مختصر لسبب صحة الخيار الصحيح بناءً على التفسير.

أرجع النتيجة حصراً بصيغة JSON خالية تماماً من أي علامات ماركداون وبدون أي كلام خارجي كالتالي:
{
  "quizQuestion": "...",
  "quizOptions": ["خيار 1", "خيار 2", "خيار 3", "خيار 4"],
  "correctOptionIndex": 0,
  "quizExplanation": "..."
}`;

  const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

  const providers: Array<{ key: "google" | "groq" | "openrouter"; name: string; clientKey: string }> = [
    { key: "google", name: "Gemini (Google AI)", clientKey: googleKey.trim() },
    { key: "groq", name: "Groq AI", clientKey: groqKey.trim() },
    { key: "openrouter", name: "OpenRouter AI", clientKey: openRouterKey.trim() }
  ];

  const maxRetries = 3;

  for (let iteration = 1; iteration <= maxRetries; iteration++) {
    for (let pIdx = 0; pIdx < providers.length; pIdx++) {
      const provider = providers[pIdx];

      if (onStatusUpdate) {
        onStatusUpdate(
          `جاري إنشاء سؤال الاختبار بواسطة ${provider.name} (المحاولة ${iteration} من ${maxRetries})...`,
          provider.name,
          iteration
        );
      }

      try {
        const aiRes = await callAiGenerate({
          query: prompt,
          provider: provider.key,
          googleKey,
          openRouterKey,
          groqKey
        });

        if (aiRes.ok && aiRes.text) {
          let parsedAI;
          try {
            parsedAI = JSON.parse(aiRes.text);
          } catch {
            const match = aiRes.text.match(/```json\n([\s\S]*?)\n```/) || aiRes.text.match(/\{[\s\S]*\}/);
            if (match) parsedAI = JSON.parse(match[1] || match[0]);
          }

          if (
            parsedAI &&
            parsedAI.quizQuestion &&
            Array.isArray(parsedAI.quizOptions) &&
            parsedAI.quizOptions.length === 4 &&
            typeof parsedAI.correctOptionIndex === 'number' &&
            parsedAI.correctOptionIndex >= 0 &&
            parsedAI.correctOptionIndex < 4
          ) {
            return {
              success: true,
              quiz: {
                quizQuestion: parsedAI.quizQuestion,
                quizOptions: parsedAI.quizOptions,
                correctOptionIndex: parsedAI.correctOptionIndex,
                quizExplanation: parsedAI.quizExplanation || "الإجابة الصحيحة مستفادة مباشرة من التفسير الميسر للآية الكريمة.",
                providerUsed: aiRes.provider || provider.name
              }
            };
          }
        } else if (aiRes.backendUnavailable && !googleKey.trim() && !groqKey.trim() && !openRouterKey.trim()) {
          // Static deploy with no keys at all — stop immediately and tell the user clearly
          return {
            success: false,
            error: "يرجى إدخال مفتاح Google Gemini API في الصفحة الرئيسية أو صفحة الإعدادات ليعمل الذكاء الاصطناعي."
          };
        } else if (aiRes.fatalAuthError) {
          const hasOtherKeys = providers.some((p, idx) => idx > pIdx && !!p.clientKey);
          if (!hasOtherKeys && aiRes.backendUnavailable) {
            return {
              success: false,
              error: `مفتاح ${provider.name} غير صالح أو مرفوض: ${aiRes.error}`
            };
          }
          continue;
        } else if (aiRes.backendUnavailable && !provider.clientKey) {
          // Skip sleeping 5s on unconfigured providers when running on pure static hosting
          continue;
        }
      } catch (err) {
        console.warn(`Generation attempt ${iteration} with ${provider.name} failed:`, err);
      }

      // If not the very last provider in the last iteration, wait 5 seconds delay
      if (!(iteration === maxRetries && pIdx === providers.length - 1)) {
        if (onStatusUpdate) {
          onStatusUpdate(
            `لم يستجب خادم ${provider.name}. انتظار 5 ثوانٍ قبل الاتصال بالخادم التالي...`,
            provider.name,
            iteration
          );
        }
        await delay(5000);
      }
    }
  }

  // All 3 retries across all 3 providers failed
  return {
    success: false,
    error: "تعذر الاتصال بجميع خوادم الذكاء الاصطناعي لإنشاء السؤال بعد 3 محاولات متكررة."
  };
}

// In-memory & localStorage cache for fetched verse tafsir data
const verseCache: Map<number, VerseTafsir> = new Map();

// Helper to clean Arabic Surah Name prefix if needed
function cleanSurahName(rawName: string): string {
  if (!rawName) return "السورة";
  return rawName.replace(/^سُورَةُ\s+/, '').replace(/^سورة\s+/, '');
}

/**
 * Dynamic Fetch Function for any verse from 1 to 6236
 * 1. Fetches verse Uthmani text & Al-Muyassar Tafsir from Alquran Cloud API
 * 2. Connects to Gemini API to generate real-life practical example & interactive quiz card
 */
export async function fetchVerseTafsir(verseIndex: number): Promise<VerseTafsir> {
  const safeIndex = Math.max(1, Math.min(verseIndex, TOTAL_QURAN_VERSES));

  // Check in-memory cache
  if (verseCache.has(safeIndex)) {
    return verseCache.get(safeIndex)!;
  }

  // Check localStorage cache
  try {
    const cachedLocal = localStorage.getItem(`sitesec_verse_cache_${safeIndex}`);
    if (cachedLocal) {
      const parsed = JSON.parse(cachedLocal) as VerseTafsir;
      verseCache.set(safeIndex, parsed);
      return parsed;
    }
  } catch {
    // Ignore localStorage read error
  }

  try {
    // Step 1: Parallel Fetch from Al Quran Cloud API
    const [uthmaniRes, muyassarRes] = await Promise.all([
      fetch(`https://api.alquran.cloud/v1/ayah/${safeIndex}/ar.uthmani`),
      fetch(`https://api.alquran.cloud/v1/ayah/${safeIndex}/ar.muyassar`)
    ]);

    const uthmaniData = await uthmaniRes.json();
    const muyassarData = await muyassarRes.json();

    if (!uthmaniRes.ok || !muyassarRes.ok || uthmaniData.code !== 200 || muyassarData.code !== 200) {
      throw new Error("Failed to fetch verse from Alquran Cloud API");
    }

    const verseText = uthmaniData.data.text;
    const tafsirText = muyassarData.data.text;
    const surahName = cleanSurahName(uthmaniData.data.surah.name);
    const surahNumber = uthmaniData.data.surah.number;
    const verseNumber = uthmaniData.data.numberInSurah;

    // Step 2: Use Gemini API to generate practical example & MCQ quiz
    let realLifeExample = `عند قراءة قوله تعالى ﴿${verseText}﴾، يستشعر المسلم عظمة التوجيه الإلهي ويسعى لتطبيق هدى هذه الآية المباركة في تعاملاته ونيته الصالحة. هذا الوعي يدفعه لملازمة التقوى وإصلاح العمل في كل شؤون حياته.`;
    let tafsirEvidence = `الدليل من نص التفسير الميسر المذكور: قوله "${tafsirText.slice(0, 140)}..." وهو الشاهد المباشر الذي يدل بدقة على وجوب العمل بهذا التوجيه في حياة المسلم.`;
    let quizQuestion = `ما هو المعنى والمقصد الأساسي الموضح في التفسير الميسر للآية الكريمة (سورة ${surahName} - آية ${verseNumber})؟`;
    let quizOptions = [
      `الامتثال للتوجيه الإلهي وتدبر التفسير الميسر المذكور`,
      `إهمال العمل والاعتماد التام دون أخذ بالأسباب`,
      `القراءة فقط دون تفكر أو استيعاب للمعارف الشرعية`,
      `عدم الاهتمام بدراسة آيات القرآن الكريم`
    ];
    let correctOptionIndex = 0;
    let quizExplanation = `التفسير الميسر يوضح المعنى المباشر للآية ليتدبرها المسلم ويعمل بما فيها من نور وهداية.`;

    try {
      const googleKey = localStorage.getItem('GOOGLE_API_KEY') || '';
      const openRouterKey = localStorage.getItem('OPENROUTER_API_KEY') || '';
      const groqKey = localStorage.getItem('GROQ_API_KEY') || '';

      const prompt = `الآية الكريمة: ﴿ ${verseText} ﴾
السورة: ${surahName} - رقم الآية: ${verseNumber}
التفسير الميسر المعتمد: ${tafsirText}

المطلوب بدقة وإتقان:
1) تطبيق عملي ومثال من الواقع يربط هدى الآية بحياة المسلم وسلوكه اليومي، بشرط صارم أن يكون في جملتين أو ثلاث جمل كحد أقصى (لا تزد عن 3 جمل إطلاقاً).
2) استخراج "الدليل على صحة ذلك من التفسير": استخرج واقتبس الشاهد والعبارة الدقيقة من نص التفسير الميسر المكتوب أمامك أعلاه فقط (وليس من أي مصدر أو كتاب خارجي آخر)، مع بيان وجيز لكيفية دلالة عبارة التفسير على صحة هذا المثال الواقعي.
3) سؤال اختباري تفاعلي لقياس الفهم والاستيعاب مع 4 خيارات، وتحديد رقم الخيار الصحيح (من 0 إلى 3)، مع شرح مختصر لسبب صحة الخيار.

أرجع النتيجة حصراً بصيغة JSON خالية من أي علامات أو نصوص إضافية كالتالي:
{
  "realLifeExample": "مثال عملي مركز في جملتين أو 3 جمل كحد أقصى...",
  "tafsirEvidence": "الدليل من التفسير الميسر: الشاهد المباشر من عبارات التفسير أعلاه هو قوله [...] وهذا يثبت صحة التطبيق الواقعي...",
  "quizQuestion": "...",
  "quizOptions": ["خيار 1", "خيار 2", "خيار 3", "خيار 4"],
  "correctOptionIndex": 0,
  "quizExplanation": "..."
}`;

      const aiData = await callAiGenerate({
        query: prompt,
        provider: 'auto',
        googleKey,
        openRouterKey,
        groqKey
      });

      if (aiData.ok && aiData.text) {
        let parsedAI;
        try {
          parsedAI = JSON.parse(aiData.text);
        } catch {
          const match = aiData.text.match(/```json\n([\s\S]*?)\n```/) || aiData.text.match(/\{[\s\S]*\}/);
          if (match) parsedAI = JSON.parse(match[1] || match[0]);
        }

        if (parsedAI) {
          if (parsedAI.realLifeExample) realLifeExample = parsedAI.realLifeExample;
          if (parsedAI.tafsirEvidence) tafsirEvidence = parsedAI.tafsirEvidence;
          if (parsedAI.quizQuestion) quizQuestion = parsedAI.quizQuestion;
          if (Array.isArray(parsedAI.quizOptions) && parsedAI.quizOptions.length === 4) {
            quizOptions = parsedAI.quizOptions;
          }
          if (typeof parsedAI.correctOptionIndex === 'number' && parsedAI.correctOptionIndex >= 0 && parsedAI.correctOptionIndex < 4) {
            correctOptionIndex = parsedAI.correctOptionIndex;
          }
          if (parsedAI.quizExplanation) quizExplanation = parsedAI.quizExplanation;
        }
      }
    } catch (aiErr) {
      console.warn("Gemini AI generation fallback used for verse:", safeIndex, aiErr);
    }

    const result: VerseTafsir = {
      id: safeIndex,
      surahName,
      surahNumber,
      verseNumber,
      page: uthmaniData?.data?.page || Math.min(604, Math.max(1, Math.ceil(safeIndex / 10.3))),
      arabicText: verseText,
      tafsir: tafsirText,
      realLifeExample,
      tafsirEvidence,
      sources: "التفسير الميسر (مجمع الملك فهد لطباعة المصحف الشريف) - Alquran Cloud",
      quizQuestion,
      quizOptions,
      correctOptionIndex,
      quizExplanation
    };

    // Save in cache
    verseCache.set(safeIndex, result);
    try {
      localStorage.setItem(`sitesec_verse_cache_${safeIndex}`, JSON.stringify(result));
    } catch {
      // Ignore storage full or quota error
    }

    return result;

  } catch (err) {
    console.error("Error fetching verse:", safeIndex, err);
    // Ultimate fallback object so the application never breaks
    return {
      id: safeIndex,
      surahName: "تفسير القرآن",
      surahNumber: 1,
      verseNumber: safeIndex,
      arabicText: `آية رقم ${safeIndex} من كتاب الله العزيز`,
      tafsir: "تأمل وتفسير ميسر للآية الكريمة، تدعو إلى الإيمان والتقوى والتفكر في آيات الله العزيز الحكيم.",
      realLifeExample: "تطبيق هدى الآية العظيم في الحياة اليومية والمعاملات الأخلاقية العالية في جملتين مركزتين.",
      tafsirEvidence: "الدليل من التفسير الميسر المذكور: دلالة التفسير الصريحة على ترسيخ الإيمان والعمل الصالح والتزام أمر الله.",
      sources: "التفسير الميسر - Alquran Cloud",
      quizQuestion: `ما الغاية الأساسية المستفادة من الآية الكريمة رقم ${safeIndex}؟`,
      quizOptions: [
        "ترسيخ الإيمان والتقوى والعمل الصالح وفق القرآن الكريم",
        "اتباع الظن والهوى بغير هدى",
        "ترك التفكر والتدبر في كتاب الله",
        "إهمال العمل والتعلم"
      ],
      correctOptionIndex: 0,
      quizExplanation: "آيات القرآن الكريم جاءت كلها لهداية البشرية وترسيخ الإيمان والعمل الصالح."
    };
  }
}

export interface VerseRangeItem {
  verseNumber: number; // رقم الآية داخل السورة
  globalVerseId: number; // الرقم الشامل من 1 إلى 6236
  surahNumber: number;
  surahName: string;
  page?: number;
  arabicText: string;
  tafsir: string;
  realLifeExample: string;
  tafsirEvidence: string;
  quiz: {
    question: string;
    options: string[];
    correctOptionIndex: number;
    explanation: string;
  };
}

/**
 * Custom Verse Range Generation (e.g. Surat An-Nahl verses 76 to 88)
 * Follows the exact 3-step request flow:
 * 1. Request to fetch all verses text (ar.uthmani)
 * 2. Request to fetch all tafsirs (ar.muyassar)
 * 3. A SINGLE batched request to Gemini to generate real-life examples and quizzes for ALL verses at once!
 */
export async function fetchAndGenerateVerseRange(
  surahNumber: number,
  fromVerse: number,
  toVerse: number,
  onProgress?: (step: number, totalSteps: number, message: string) => void
): Promise<{ success: boolean; data?: VerseRangeItem[]; error?: string }> {
  try {
    const safeFrom = Math.min(fromVerse, toVerse);
    const safeTo = Math.max(fromVerse, toVerse);

    // 1. Request 1: Fetch Uthmani text of all verses in the Surah
    if (onProgress) onProgress(1, 3, "جاري جلب نصوص الآيات بالرسم العثماني من المصحف الشريف...");
    const versesRes = await fetch(`https://api.alquran.cloud/v1/surah/${surahNumber}/ar.uthmani`);
    if (!versesRes.ok) throw new Error("تعذر جلب نصوص الآيات من خادم المصحف.");
    const versesData = await versesRes.json();
    if (versesData.code !== 200 || !versesData.data?.ayahs) {
      throw new Error("استجابة غير صالحة من خادم المصحف.");
    }

    // 2. Request 2: Fetch Muyassar Tafsir of all verses in the Surah
    if (onProgress) onProgress(2, 3, "جاري جلب التفسير الميسر المعتمد لآيات السورة...");
    const tafsirsRes = await fetch(`https://api.alquran.cloud/v1/surah/${surahNumber}/ar.muyassar`);
    if (!tafsirsRes.ok) throw new Error("تعذر جلب التفسير الميسر من خادم المصحف.");
    const tafsirsData = await tafsirsRes.json();
    if (tafsirsData.code !== 200 || !tafsirsData.data?.ayahs) {
      throw new Error("استجابة غير صالحة لخادم التفسير الميسر.");
    }

    const surahName = cleanSurahName(versesData.data.name);

    // Filter ayahs within the requested range
    const selectedAyahs: any[] = versesData.data.ayahs.filter(
      (a: any) => a.numberInSurah >= safeFrom && a.numberInSurah <= safeTo
    );
    const selectedTafsirs: any[] = tafsirsData.data.ayahs.filter(
      (a: any) => a.numberInSurah >= safeFrom && a.numberInSurah <= safeTo
    );

    if (selectedAyahs.length === 0) {
      return {
        success: false,
        error: `لم يتم العثور على آيات ضمن النطاق المطلوب (${safeFrom} إلى ${safeTo}) في سورة ${surahName}.`
      };
    }

    // Prepare compact summary payload for Gemini
    const versesSummaryForAI = selectedAyahs.map((a: any, index: number) => {
      const tafsirObj = selectedTafsirs[index] || selectedTafsirs.find((t: any) => t.numberInSurah === a.numberInSurah);
      return {
        verseNumber: a.numberInSurah,
        text: a.text,
        tafsir: tafsirObj ? tafsirObj.text : ''
      };
    });

    // 3. Request 3: Single batched request to Gemini for ALL verses
    if (onProgress) {
      onProgress(
        3, 
        3, 
        `جاري إرسال ريكوست موحد إلى Gemini لتوليد الأمثلة الواقعية والأسئلة لجميع الآيات (${selectedAyahs.length} آية) دفعة واحدة...`
      );
    }

    const googleKey = localStorage.getItem('GOOGLE_API_KEY') || '';
    const openRouterKey = localStorage.getItem('OPENROUTER_API_KEY') || '';
    const groqKey = localStorage.getItem('GROQ_API_KEY') || '';

    const prompt = `أنت عالم وخبير في التفسير والتربية بالقرآن الكريم.
أمامك مجموعة آيات مباركة متتالية من سورة ${surahName} (من الآية ${safeFrom} إلى الآية ${safeTo})، مرفقة بنصوصها القرآنية وتفسيرها الميسر المعتمد:

${JSON.stringify(versesSummaryForAI, null, 2)}

المطلوب بدقة وإتقان فائقين لجميع الآيات المذكورة في ريكوست واحد موحد:
لكل آية من الآيات أعلاه (من الآية ${safeFrom} إلى الآية ${safeTo}):
1) "realLifeExample": مثال من الواقع وتطبيق عملي يربط هدى الآية بسلوك المسلم في حياته المعاصرة، في جملتين أو ثلاث جمل مركزة فقط.
2) "tafsirEvidence": الدليل من نص التفسير الميسر المرفق أعلاه فقط (اقتباس مباشر للشاهد من عبارات التفسير مع بيان وجيز لدلالته).
3) "quiz": سؤال اختباري دقيق يقيس الفهم والاستيعاب مع 4 خيارات إجابة (خيار واحد صحيح و3 خيارات خطأ منطقية)، ورقم الخيار الصحيح (correctOptionIndex من 0 إلى 3)، وتوضيح مختصر لسبب صحة الخيار (explanation).

أرجع النتيجة حصراً بصيغة JSON خالية تماماً من أي علامات ماركداون وبدون نصوص خارجية، وفق الهيكل التالي بالضبط:
{
  "verses": [
    {
      "verseNumber": ${safeFrom},
      "realLifeExample": "مثال من الواقع مركز في 2-3 جمل...",
      "tafsirEvidence": "الدليل من التفسير الميسر: قوله [...] وهو الشاهد على...",
      "quiz": {
        "question": "ما المستفاد من الآية الكريمة؟",
        "options": ["خيار 1", "خيار 2", "خيار 3", "خيار 4"],
        "correctOptionIndex": 0,
        "explanation": "شرح سبب صحة الخيار..."
      }
    }
  ]
}`;

    let aiVersesMap: Map<number, any> = new Map();

    try {
      const aiData = await callAiGenerate({
        query: prompt,
        provider: 'auto',
        googleKey,
        openRouterKey,
        groqKey,
        systemInstruction: 'You are an elite Islamic scholar AI. Return strictly valid JSON containing the analyzed verses array.'
      });

      if (aiData.ok && aiData.text) {
        let parsed: any;
        try {
          parsed = JSON.parse(aiData.text);
        } catch {
          const match = aiData.text.match(/```json\n([\s\S]*?)\n```/) || aiData.text.match(/\{[\s\S]*\}/);
          if (match) parsed = JSON.parse(match[1] || match[0]);
        }

        if (parsed && Array.isArray(parsed.verses)) {
          for (const v of parsed.verses) {
            if (typeof v.verseNumber === 'number') {
              aiVersesMap.set(v.verseNumber, v);
            }
          }
        } else if (Array.isArray(parsed)) {
          for (const v of parsed) {
            if (typeof v.verseNumber === 'number') {
              aiVersesMap.set(v.verseNumber, v);
            }
          }
        }
      }
    } catch (aiErr) {
      console.warn("AI generation error for range, using graceful fallback:", aiErr);
    }

    // Merge API data + AI responses into complete VerseRangeItem objects
    const finalItems: VerseRangeItem[] = selectedAyahs.map((a: any, idx: number) => {
      const tafsirObj = selectedTafsirs[idx] || selectedTafsirs.find((t: any) => t.numberInSurah === a.numberInSurah);
      const tafsirText = tafsirObj ? tafsirObj.text : 'تفسير ميسر يوضح المعنى الإجمالي للآية الكريمة.';
      const aiItem = aiVersesMap.get(a.numberInSurah);

      const realLifeExample = aiItem?.realLifeExample || 
        `عند تدبر قوله تعالى ﴿${a.text.slice(0, 50)}...﴾، يستحضر المسلم أهمية استشعار هدى القرآن والعمل بما فيه في واقعه المعاصر وعلاقاته، متقرباً إلى الله بصالح الأعمال.`;

      const tafsirEvidence = aiItem?.tafsirEvidence || 
        `الدليل من التفسير الميسر المعتمد: قوله "${tafsirText.slice(0, 100)}..." وهو الشاهد الصريح على توجيه المسلم للعمل بما يرضي الله.`;

      const quiz = (aiItem?.quiz && Array.isArray(aiItem.quiz.options) && aiItem.quiz.options.length === 4) 
        ? {
            question: aiItem.quiz.question || `ما هو المعنى الأساسي المستفاد من الآية ${a.numberInSurah} من سورة ${surahName}؟`,
            options: aiItem.quiz.options,
            correctOptionIndex: typeof aiItem.quiz.correctOptionIndex === 'number' ? aiItem.quiz.correctOptionIndex : 0,
            explanation: aiItem.quiz.explanation || "الإجابة الصحيحة مستفادة مباشرة من التفسير الميسر للآية الكريمة."
          }
        : {
            question: `ما هو التوجيه والواجب الأهم المذكور في تفسير الآية الكريمة (آية ${a.numberInSurah})؟`,
            options: [
              "تدبر هدى الآية والالتزام بمقتضاها في القول والعمل",
              "الاقتصار على التلاوة دون فهم المعاني أو العمل",
              "إهمال وصايا القرآن والاتباع بغير علم",
              "عدم البحث في التفسير الميسر"
            ],
            correctOptionIndex: 0,
            explanation: "التفسير الميسر يبين المعنى المراد ليسترشد به المسلم في حياته."
          };

      return {
        verseNumber: a.numberInSurah,
        globalVerseId: a.number,
        surahNumber,
        surahName,
        page: a.page,
        arabicText: a.text,
        tafsir: tafsirText,
        realLifeExample,
        tafsirEvidence,
        quiz
      };
    });

    return {
      success: true,
      data: finalItems
    };

  } catch (error: any) {
    console.error("fetchAndGenerateVerseRange error:", error);
    return {
      success: false,
      error: error.message || "حدث خطأ أثناء جلب وتوليد بيانات الآيات."
    };
  }
}
