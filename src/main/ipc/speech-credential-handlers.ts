import { elevenLabsSpeechKey } from '../speech/elevenlabs-api-key-store'
import {
  clearOpenAiSpeechApiKey,
  getOpenAiSpeechApiKeyProtection,
  hasOpenAiSpeechApiKey
} from '../speech/openai-api-key-store'
import {
  saveVerifiedElevenLabsSpeechApiKey,
  saveVerifiedOpenAiCompatibleSpeechProvider,
  saveVerifiedOpenAiSpeechApiKey
} from '../speech/speech-api-key-verification'
import {
  clearOpenAiCompatibleSpeechProvider,
  summarizeOpenAiCompatibleSpeechProvider
} from '../speech/openai-compatible-speech-provider-store'
import type { OpenAiCompatibleSpeechProvider } from '../../shared/speech/speech-types'
import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'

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
  ipc.handle('speech:getElevenLabsApiKeyStatus', async () => ({
    configured: await elevenLabsSpeechKey.has(),
    protection: await elevenLabsSpeechKey.protection()
  }))
  ipc.handle('speech:saveElevenLabsApiKey', async (_event, apiKey: string) => {
    await saveVerifiedElevenLabsSpeechApiKey(apiKey)
    return { configured: true, protection: await elevenLabsSpeechKey.protection() }
  })
  ipc.handle('speech:clearElevenLabsApiKey', async () => {
    await elevenLabsSpeechKey.clear()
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
