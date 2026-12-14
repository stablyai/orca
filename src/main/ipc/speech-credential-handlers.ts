import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import {
  clearOpenAiSpeechApiKey,
  getOpenAiSpeechApiKeyProtection,
  hasOpenAiSpeechApiKey
} from '../speech/openai-api-key-store'
import {
  saveVerifiedOpenAiCompatibleSpeechProvider,
  saveVerifiedOpenAiSpeechApiKey
} from '../speech/openai-api-key-verification'
import {
  clearOpenAiCompatibleSpeechProvider,
  summarizeOpenAiCompatibleSpeechProvider
} from '../speech/openai-compatible-speech-provider-store'
import {
  clearGeminiLiveApiKey,
  getGeminiLiveApiKeyProtection,
  hasGeminiLiveApiKey,
  saveGeminiLiveApiKey
} from '../speech/gemini-live-api-key-store'
import type { OpenAiCompatibleSpeechProvider } from '../../shared/speech/speech-types'

/** Host-only speech and live voice credentials; raw keys never cross back into the renderer. */
export function registerSpeechCredentialHandlers(ipc: IpcHandleRegistrar): void {
  ipc.handle('speech:getOpenAiApiKeyStatus', async () => ({
    configured: await hasOpenAiSpeechApiKey(),
    protection: await getOpenAiSpeechApiKeyProtection()
  }))
  ipc.handle('speech:saveOpenAiApiKey', async (_event, apiKey: string) => {
    await saveVerifiedOpenAiSpeechApiKey(apiKey)
    return { configured: true, protection: await getOpenAiSpeechApiKeyProtection() }
  })
  ipc.handle('speech:clearOpenAiApiKey', async () => {
    await clearOpenAiSpeechApiKey()
    return { configured: false, protection: null }
  })
  ipc.handle('speech:getGeminiLiveApiKeyStatus', async () => ({
    configured: await hasGeminiLiveApiKey(),
    protection: await getGeminiLiveApiKeyProtection()
  }))
  ipc.handle('speech:saveGeminiLiveApiKey', async (_event, apiKey: string) => {
    await saveGeminiLiveApiKey(apiKey)
    return { configured: true, protection: await getGeminiLiveApiKeyProtection() }
  })
  ipc.handle('speech:clearGeminiLiveApiKey', async () => {
    await clearGeminiLiveApiKey()
    return { configured: false, protection: null }
  })
  ipc.handle('speech:getOpenAiCompatibleProvider', async () => {
    try {
      return await summarizeOpenAiCompatibleSpeechProvider()
    } catch {
      return null
    }
  })
  ipc.handle(
    'speech:saveOpenAiCompatibleProvider',
    (_event, input: OpenAiCompatibleSpeechProvider) =>
      saveVerifiedOpenAiCompatibleSpeechProvider(input)
  )
  ipc.handle('speech:clearOpenAiCompatibleProvider', () => clearOpenAiCompatibleSpeechProvider())
}
