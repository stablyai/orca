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
  clearDeepgramSpeechApiKey,
  getDeepgramSpeechApiKeyProtection,
  hasDeepgramSpeechApiKey
} from '../speech/deepgram-api-key-store'
import { saveVerifiedDeepgramSpeechApiKey } from '../speech/deepgram-transcription-client'
import type { OpenAiCompatibleSpeechProvider } from '../../shared/speech/speech-types'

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

  ipc.handle('speech:getDeepgramApiKeyStatus', async () => ({
    configured: await hasDeepgramSpeechApiKey(),
    protection: await getDeepgramSpeechApiKeyProtection()
  }))
  ipc.handle('speech:saveDeepgramApiKey', async (_event, apiKey: string) => {
    await saveVerifiedDeepgramSpeechApiKey(apiKey)
    return { configured: true, protection: await getDeepgramSpeechApiKeyProtection() }
  })
  ipc.handle('speech:clearDeepgramApiKey', async () => {
    await clearDeepgramSpeechApiKey()
    return { configured: false, protection: null }
  })
}
