import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type { OpenAiCompatibleSpeechProvider } from '../../shared/speech/speech-types'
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
  clearSonioxSpeechApiKey,
  getSonioxSpeechApiKeyProtection,
  hasSonioxSpeechApiKey
} from '../speech/soniox-api-key-store'
import { saveVerifiedSonioxSpeechApiKey } from '../speech/soniox-key-verification'

export function registerCloudSpeechCredentialHandlers(ipc: IpcHandleRegistrar): void {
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
  ipc.handle('speech:getSonioxApiKeyStatus', async () => ({
    configured: await hasSonioxSpeechApiKey(),
    protection: await getSonioxSpeechApiKeyProtection()
  }))
  ipc.handle('speech:saveSonioxApiKey', async (_event, apiKey: string) => {
    await saveVerifiedSonioxSpeechApiKey(apiKey)
    return { configured: true, protection: await getSonioxSpeechApiKeyProtection() }
  })
  ipc.handle('speech:clearSonioxApiKey', async () => {
    await clearSonioxSpeechApiKey()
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
