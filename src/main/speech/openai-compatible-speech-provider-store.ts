import { ApiKeyFileUnreadableError } from '../credentials/api-key-file-unreadable-error'
import { isSecretUnavailableError } from '../credentials/protected-secret-async-cache'
import { z } from 'zod'
import { liveElectronSyncEncryptionAvailable } from '../credentials/electron-sync-secret-sealing'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'
import { inCredentialFileOrder } from '../credentials/credential-file-io'
import { savedCredentialUnreadable } from '../credentials/saved-credential-readability'
import type {
  OpenAiCompatibleSpeechProvider,
  OpenAiCompatibleSpeechProviderSummary
} from '../../shared/speech/speech-types'
import { openAiCompatibleTranscriptionUrl } from '../../shared/speech/openai-compatible-endpoint'
import { createSpeechSaveOrder, type SpeechSaveTurn } from './speech-save-order'

// URL, model and key are sealed together so a key can never be sent to a host it wasn't saved for.
const store = createEncryptedApiKeyFileStore({
  fileName: 'openai-compatible-speech-provider.enc',
  envelopePrefix: 'orca-openai-compatible-speech:v1:',
  providerLabel: 'OpenAI-compatible speech provider',
  logScope: 'speech'
})

export const compatibleSpeechSaveOrder = createSpeechSaveOrder()
export const inCompatibleSpeechOrder = <T>(run: () => Promise<T>): Promise<T> =>
  inCredentialFileOrder(`${store.envelopeFile().path}.mutation`, run)
export const hasOpenAiCompatibleSpeechProvider = store.has
export const openAiCompatibleSpeechProviderEnvelopeFile = store.envelopeFile

export function clearOpenAiCompatibleSpeechProvider(): Promise<void> {
  const order = compatibleSpeechSaveOrder.take()
  return inCompatibleSpeechOrder(async () => {
    await store.clear()
    order.land()
  })
}

const providerSchema = lazyZodSchema(
  () =>
    z.object({
      baseUrl: z.string().catch(''),
      model: z.string().catch(''),
      apiKey: z.string().catch('')
    }) satisfies z.ZodType<OpenAiCompatibleSpeechProvider>
)

const strictProviderSchema = lazyZodSchema(
  () =>
    z.object({
      baseUrl: z.string(),
      model: z.string(),
      apiKey: z.string()
    }) satisfies z.ZodType<OpenAiCompatibleSpeechProvider>
)

export async function readOpenAiCompatibleSpeechProvider(
  liveAvailable?: boolean
): Promise<OpenAiCompatibleSpeechProvider | null> {
  if (!(await store.has())) {
    return null
  }
  const raw = await store.read(liveAvailable).catch((error: unknown) => {
    if (error instanceof Error && error.message.startsWith('secrets_unavailable:')) {
      throw new Error('OpenAI-compatible speech provider API key could not be decrypted', {
        cause: error
      })
    }
    throw error
  })
  return parseProvider(raw)
}

function parseProvider(raw: string | null): OpenAiCompatibleSpeechProvider | null {
  if (raw === null) {
    return null
  }
  return providerSchema.parse(JSON.parse(raw))
}

/** Headless hosts may not open a desktop-sealed file; checks the disk quietly, since readiness is polled. */
export async function canReadOpenAiCompatibleSpeechProvider(): Promise<boolean> {
  return (
    (await store.has()) && (await savedCredentialUnreadable(store.envelopeFile())) === undefined
  )
}

export async function summarizeOpenAiCompatibleSpeechProvider(): Promise<OpenAiCompatibleSpeechProviderSummary | null> {
  const provider = await readOpenAiCompatibleSpeechProvider()
  return provider
    ? { baseUrl: provider.baseUrl, model: provider.model, hasApiKey: provider.apiKey !== '' }
    : null
}

/** A blank key keeps the saved one only while the base URL reaches the same endpoint. */
export async function resolveOpenAiCompatibleSpeechProviderForSave(
  input: OpenAiCompatibleSpeechProvider,
  liveAvailable?: boolean
): Promise<{ provider: OpenAiCompatibleSpeechProvider; requireSealed: boolean }> {
  const baseUrl = input.baseUrl.trim()
  const model = input.model.trim()
  openAiCompatibleTranscriptionUrl(baseUrl)
  if (!model) {
    throw new Error('Enter the model name the provider expects')
  }
  const typedKey = input.apiKey.trim()
  if (typedKey) {
    return { provider: { baseUrl, model, apiKey: typedKey }, requireSealed: false }
  }
  const kept = await savedKeyFor(baseUrl, liveAvailable)
  return {
    provider: { baseUrl, model, apiKey: kept.apiKey },
    requireSealed: kept.requireSealed
  }
}

export async function resolveOpenAiCompatibleSpeechProviderInput(
  input: OpenAiCompatibleSpeechProvider,
  liveAvailable?: boolean
): Promise<OpenAiCompatibleSpeechProvider> {
  return (await resolveOpenAiCompatibleSpeechProviderForSave(input, liveAvailable)).provider
}

async function savedKeyFor(
  baseUrl: string,
  liveAvailable?: boolean
): Promise<{ apiKey: string; requireSealed: boolean }> {
  const available = liveAvailable ?? (await liveElectronSyncEncryptionAvailable())
  try {
    const entry = await store.readForUpdate(available)
    if (entry === null) {
      return { apiKey: '', requireSealed: false }
    }
    const saved = strictProviderSchema.parse(JSON.parse(entry.value))
    const sameEndpoint =
      openAiCompatibleTranscriptionUrl(saved.baseUrl) === openAiCompatibleTranscriptionUrl(baseUrl)
    return sameEndpoint
      ? { apiKey: saved.apiKey, requireSealed: entry.sealed && saved.apiKey !== '' }
      : { apiKey: '', requireSealed: false }
  } catch (error) {
    // A key that cannot be read must not be replaced by a blank one, whatever the reason.
    if (error instanceof ApiKeyFileUnreadableError) {
      throw error
    }
    throw new Error(
      isSecretUnavailableError(error)
        ? 'OpenAI-compatible speech provider API key could not be decrypted because the key store is unavailable'
        : 'OpenAI-compatible speech provider could not be read. Enter the key again or remove the provider.',
      { cause: error }
    )
  }
}

export async function saveOpenAiCompatibleSpeechProvider(
  provider: OpenAiCompatibleSpeechProvider,
  liveAvailable?: boolean,
  options?: { requireSealed?: boolean; turn?: SpeechSaveTurn }
): Promise<void> {
  const order = options?.turn ?? compatibleSpeechSaveOrder.take()
  return inCompatibleSpeechOrder(async () => {
    options?.turn?.assertCurrent()
    const available = liveAvailable ?? (await liveElectronSyncEncryptionAvailable())
    await store.save(JSON.stringify(provider), available, options)
    order.land()
  })
}
