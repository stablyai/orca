import type { IpcHandleRegistrar } from './lazy-ipc-handle-group'
import type {
  GrokSpeechProvider,
  OpenAiCompatibleSpeechProvider
} from '../../shared/speech/speech-types'
import {
  clearGrokSpeechProvider,
  summarizeGrokSpeechProvider
} from '../speech/grok-speech-provider-store'
import { saveVerifiedGrokSpeechProvider } from '../speech/grok-speech-provider-verification'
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

/** Saves and clears cloud speech credentials; no handler returns a saved key. */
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
  ipc.handle('speech:getGrokProvider', async () => {
    try {
      return await summarizeGrokSpeechProvider()
    } catch {
      return null
    }
  })
  ipc.handle('speech:saveGrokProvider', (_event, input: GrokSpeechProvider) =>
    saveVerifiedGrokSpeechProvider(input)
  )
  ipc.handle('speech:clearGrokProvider', () => clearGrokSpeechProvider())
}
