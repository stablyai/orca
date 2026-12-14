import type { SecretAtRestProtection } from '../../../../../shared/secure-storage/secret-at-rest-protection'

export type GeminiLiveApiKeyStatus = {
  configured: boolean
  protection: SecretAtRestProtection | null
}

export async function fetchGeminiLiveApiKeyStatus(): Promise<GeminiLiveApiKeyStatus | null> {
  const reader = window.api.speech.getGeminiLiveApiKeyStatus
  if (!reader) {
    return null
  }
  try {
    return await reader()
  } catch {
    return null
  }
}

export async function saveGeminiLiveApiKeyOnHost(apiKey: string): Promise<GeminiLiveApiKeyStatus> {
  const saver = window.api.speech.saveGeminiLiveApiKey
  if (!saver) {
    throw new Error('Gemini Live API key storage is unavailable on this client.')
  }
  return await saver(apiKey)
}

export async function clearGeminiLiveApiKeyOnHost(): Promise<GeminiLiveApiKeyStatus> {
  const clearer = window.api.speech.clearGeminiLiveApiKey
  if (!clearer) {
    throw new Error('Gemini Live API key storage is unavailable on this client.')
  }
  return await clearer()
}
