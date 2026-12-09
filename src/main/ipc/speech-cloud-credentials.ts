import type { OpenAiCompatibleSpeechProvider } from '../../shared/speech/speech-types'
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
  clearDoubaoSpeechCredentials,
  canReadDoubaoSpeechCredentials,
  hasDoubaoSpeechCredentials,
  getDoubaoSpeechCredentialsProtection,
  summarizeDoubaoSpeechCredentials
} from '../speech/doubao-speech-credential-store'
import { saveVerifiedDoubaoSpeechCredentials } from '../speech/doubao-credential-verification'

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
  ipc.handle('speech:getDoubaoCredentials', async () => {
    let exists: boolean
    try {
      exists = await hasDoubaoSpeechCredentials()
    } catch {
      return { provider: null, protection: null, exists: true, readable: false }
    }
    if (!exists) {
      return { provider: null, protection: null, exists: false, readable: false }
    }
    try {
      const provider = await summarizeDoubaoSpeechCredentials()
      return {
        provider,
        protection: await getDoubaoSpeechCredentialsProtection(),
        exists,
        readable: provider !== null && (await canReadDoubaoSpeechCredentials())
      }
    } catch {
      return { provider: null, protection: null, exists, readable: false }
    }
  })
  ipc.handle('speech:saveDoubaoCredentials', async (_event, input: unknown) => ({
    provider: await saveVerifiedDoubaoSpeechCredentials(input),
    protection: await getDoubaoSpeechCredentialsProtection()
  }))
  ipc.handle('speech:clearDoubaoCredentials', async () => {
    await clearDoubaoSpeechCredentials()
    return { provider: null, protection: null }
  })
}
