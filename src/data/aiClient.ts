export interface AiGenerateRequest {
  query: string;
  provider?: "google" | "groq" | "openrouter" | "auto";
  googleKey?: string;
  openRouterKey?: string;
  groqKey?: string;
  systemInstruction?: string;
}

export interface AiGenerateResponse {
  ok: boolean;
  text?: string;
  provider?: string;
  error?: string;
  backendUnavailable?: boolean;
  fatalAuthError?: boolean;
}

const DEFAULT_SYSTEM_PROMPT = `You are an elite, hyper-accurate Islamic scholar AI. 
Rule 1: Cross-verify everything across 3 major sources (e.g., Ibn Baz, Dorar Sunniyya, Al-Saadi) before answering. 
Rule 2: State the exact sources in your answer. 
Rule 3: Start your answer with a direct explanation, then give a highly relatable 'Real-Life Example' (مثال من الواقع), then provide the detailed Tafseer/Hadith ruling. 
Rule 4: Return the response strictly as a JSON object without markdown code blocks.
Rule 5: ALL your output MUST be entirely in Arabic language.`;

function cleanJsonResponse(rawText: string): string {
  if (!rawText) return "";
  let trimmed = rawText.trim();
  trimmed = trimmed.replace(/^```(?:json)?\s*/i, "").replace(/\s*```$/i, "");
  return trimmed.trim();
}

// Remember if /api/generate returned 404 (e.g., pure static hosting) so we don't spam 404s
let backendRouteMissing = false;
// Cache a working Gemini model discovered via ListModels if needed
let discoveredGeminiModel: string | null = null;

async function discoverActiveGeminiModel(apiKey: string): Promise<string | null> {
  try {
    const res = await fetch(
      `https://generativelanguage.googleapis.com/v1beta/models?key=${encodeURIComponent(apiKey.trim())}`
    );
    if (!res.ok) return null;
    const data = await res.json();
    const models: any[] = Array.isArray(data?.models) ? data.models : [];

    // Filter to models supporting generateContent and exclude image/tts/embedding/legacy 1.0/1.5/2.0
    const candidates = models
      .filter((m) => {
        const name: string = m?.name || "";
        const methods: string[] = m?.supportedGenerationMethods || [];
        return (
          methods.includes("generateContent") &&
          name.includes("gemini") &&
          !name.includes("embedding") &&
          !name.includes("tts") &&
          !name.includes("image") &&
          !name.includes("1.0") &&
          !name.includes("1.5") &&
          !name.includes("2.0") &&
          !name.includes("vision")
        );
      })
      .map((m) => (m.name as string).replace(/^models\//, ""));

    if (candidates.length === 0) return null;

    // Prefer hydrogen / flash / lite models for speed and free-tier compatibility
    const preferred =
      candidates.find((n) => n.includes("4-hydrogen")) ||
      candidates.find((n) => n.includes("flash-lite")) ||
      candidates.find((n) => n.includes("2.5-flash")) ||
      candidates.find((n) => n.includes("flash")) ||
      candidates[0];

    return preferred || null;
  } catch {
    return null;
  }
}

async function invokeGeminiRest(
  modelName: string,
  query: string,
  apiKey: string,
  systemInstruction: string
): Promise<{ status: number; ok: boolean; text?: string; error?: string }> {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${encodeURIComponent(
    apiKey.trim()
  )}`;
  const res = await fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      systemInstruction: {
        parts: [{ text: systemInstruction }],
      },
      contents: [
        {
          role: "user",
          parts: [{ text: query }],
        },
      ],
      generationConfig: {
        responseMimeType: "application/json",
      },
    }),
  });

  const data = await res.json().catch(() => null);
  if (res.ok && data?.candidates?.[0]?.content?.parts?.[0]?.text) {
    return {
      status: res.status,
      ok: true,
      text: cleanJsonResponse(data.candidates[0].content.parts[0].text),
    };
  }

  return {
    status: res.status,
    ok: false,
    error: data?.error?.message || `Google API (${modelName}) HTTP ${res.status}`,
  };
}

async function callGeminiDirect(
  query: string,
  apiKey: string,
  systemInstruction: string
): Promise<AiGenerateResponse> {
  const defaultModels = ["gemini-4-hydrogen", "gemini-3.5-flash-lite", "gemini-2.5-flash"];
  const models = discoveredGeminiModel
    ? [discoveredGeminiModel, ...defaultModels.filter((m) => m !== discoveredGeminiModel)]
    : defaultModels;

  let lastError = "Google Gemini request failed.";
  let sawNotFound = false;

  for (const modelName of models) {
    try {
      const result = await invokeGeminiRest(modelName, query, apiKey, systemInstruction);
      if (result.ok && result.text) {
        discoveredGeminiModel = modelName;
        return {
          ok: true,
          text: result.text,
          provider: "Gemini",
        };
      }

      lastError = result.error || lastError;

      // Stop immediately on invalid API key / unauthorized errors
      if (result.status === 400 || result.status === 401 || result.status === 403) {
        return {
          ok: false,
          fatalAuthError: true,
          error: lastError,
        };
      }

      if (result.status === 404) {
        sawNotFound = true;
      }
    } catch (err: any) {
      lastError = err?.message || `Google API (${modelName}) network error`;
    }
  }

  // If models returned 404, query Google's ListModels endpoint for an active model enabled on this key
  if (sawNotFound) {
    const fallbackModel = await discoverActiveGeminiModel(apiKey);
    if (fallbackModel && !models.includes(fallbackModel)) {
      try {
        const result = await invokeGeminiRest(fallbackModel, query, apiKey, systemInstruction);
        if (result.ok && result.text) {
          discoveredGeminiModel = fallbackModel;
          return {
            ok: true,
            text: result.text,
            provider: "Gemini",
          };
        }
        lastError = result.error || lastError;
      } catch (err: any) {
        lastError = err?.message || lastError;
      }
    }
  }

  return { ok: false, error: lastError };
}

async function callGroqDirect(
  query: string,
  apiKey: string,
  systemInstruction: string
): Promise<AiGenerateResponse> {
  const models = [
    "llama-3.3-70b-versatile",
    "llama3-70b-8192",
    "llama-3.1-8b-instant",
    "mixtral-8x7b-32768",
  ];
  let lastError = "Groq request failed.";

  for (const modelName of models) {
    try {
      const res = await fetch("https://api.groq.com/openai/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          model: modelName,
          messages: [
            { role: "system", content: systemInstruction },
            { role: "user", content: query },
          ],
          response_format: { type: "json_object" },
        }),
      });

      const data = await res.json().catch(() => null);
      if (res.ok && data?.choices?.[0]?.message?.content) {
        return {
          ok: true,
          text: cleanJsonResponse(data.choices[0].message.content),
          provider: "Groq",
        };
      }
      lastError = data?.error?.message || `Groq API (${modelName}) HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403) {
        return { ok: false, fatalAuthError: true, error: lastError };
      }
    } catch (err: any) {
      lastError = err?.message || `Groq (${modelName}) network error`;
    }
  }

  return { ok: false, error: lastError };
}

async function callOpenRouterDirect(
  query: string,
  apiKey: string,
  systemInstruction: string
): Promise<AiGenerateResponse> {
  const models = [
    "google/gemini-2.5-flash",
    "meta-llama/llama-3.3-70b-instruct",
    "deepseek/deepseek-chat",
    "mistralai/mistral-7b-instruct",
  ];
  let lastError = "OpenRouter request failed.";

  for (const modelName of models) {
    try {
      const res = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        headers: {
          Authorization: `Bearer ${apiKey.trim()}`,
          "Content-Type": "application/json",
          "HTTP-Referer":
            typeof window !== "undefined"
              ? window.location.origin
              : "https://shaheen-islam.vercel.app",
          "X-Title": "Shaheen Islam",
        },
        body: JSON.stringify({
          model: modelName,
          messages: [
            { role: "system", content: systemInstruction },
            { role: "user", content: query },
          ],
          response_format: { type: "json_object" },
        }),
      });

      const data = await res.json().catch(() => null);
      if (res.ok && data?.choices?.[0]?.message?.content) {
        return {
          ok: true,
          text: cleanJsonResponse(data.choices[0].message.content),
          provider: "OpenRouter",
        };
      }
      lastError =
        data?.error?.message || `OpenRouter API (${modelName}) HTTP ${res.status}`;
      if (res.status === 401 || res.status === 403) {
        return { ok: false, fatalAuthError: true, error: lastError };
      }
    } catch (err: any) {
      lastError = err?.message || `OpenRouter (${modelName}) network error`;
    }
  }

  return { ok: false, error: lastError };
}

/**
 * Unified AI generation client:
 * 1. Tries /api/generate (works in local Express server and Vercel Serverless Function /api/generate.ts).
 * 2. If /api/generate is unavailable (e.g. 404 on static hosting) or fails when a client key is provided,
 *    executes directly in the browser against public Gemini / Groq / OpenRouter REST endpoints
 *    with automatic model discovery on 404.
 */
export async function callAiGenerate(
  params: AiGenerateRequest
): Promise<AiGenerateResponse> {
  const {
    query,
    provider = "auto",
    googleKey = localStorage.getItem("GOOGLE_API_KEY") || "",
    openRouterKey = localStorage.getItem("OPENROUTER_API_KEY") || "",
    groqKey = localStorage.getItem("GROQ_API_KEY") || "",
    systemInstruction = DEFAULT_SYSTEM_PROMPT,
  } = params;

  let backendError = "";

  // Step 1: Try /api/generate unless we already discovered it returns 404
  if (!backendRouteMissing) {
    try {
      const response = await fetch("/api/generate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          query,
          provider,
          googleKey,
          openRouterKey,
          groqKey,
          systemInstruction,
        }),
      });

      if (response.status === 404 || response.status === 405) {
        backendRouteMissing = true;
      } else {
        const contentType = response.headers.get("content-type") || "";
        if (contentType.includes("application/json")) {
          const data = await response.json();
          if (response.ok && data?.text) {
            return {
              ok: true,
              text: data.text,
              provider: data.provider,
            };
          }
          backendError = data?.error || `HTTP ${response.status}`;
        } else {
          backendRouteMissing = true;
        }
      }
    } catch (err: any) {
      backendError = err?.message || "Network error";
    }
  }

  // Step 2: Direct browser-side (public) execution using user's configured keys
  const gKey = googleKey.trim();
  const grKey = groqKey.trim();
  const orKey = openRouterKey.trim();

  if (provider === "google") {
    if (gKey) return await callGeminiDirect(query, gKey, systemInstruction);
    return {
      ok: false,
      backendUnavailable: backendRouteMissing,
      error:
        backendError ||
        "يرجى إدخال مفتاح Google Gemini API في الصفحة الرئيسية أو الإعدادات ليتمكن الذكاء الاصطناعي من العمل.",
    };
  }

  if (provider === "groq") {
    if (grKey) return await callGroqDirect(query, grKey, systemInstruction);
    return {
      ok: false,
      backendUnavailable: backendRouteMissing,
      error: backendError || "لم يتم إعداد مفتاح Groq API.",
    };
  }

  if (provider === "openrouter") {
    if (orKey) return await callOpenRouterDirect(query, orKey, systemInstruction);
    return {
      ok: false,
      backendUnavailable: backendRouteMissing,
      error: backendError || "لم يتم إعداد مفتاح OpenRouter API.",
    };
  }

  // Auto cascade directly in browser
  let directError = "";
  if (gKey) {
    const res = await callGeminiDirect(query, gKey, systemInstruction);
    if (res.ok) return res;
    directError = res.error || "";
  }
  if (grKey) {
    const res = await callGroqDirect(query, grKey, systemInstruction);
    if (res.ok) return res;
    directError = res.error || directError;
  }
  if (orKey) {
    const res = await callOpenRouterDirect(query, orKey, systemInstruction);
    if (res.ok) return res;
    directError = res.error || directError;
  }

  return {
    ok: false,
    backendUnavailable: backendRouteMissing,
    error:
      directError ||
      backendError ||
      "يرجى إضافة مفتاح Google Gemini API في الصفحة الرئيسية أو صفحة الإعدادات لتشغيل الذكاء الاصطناعي.",
  };
}
