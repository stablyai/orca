import { z } from 'zod'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'
import { savedCredentialUnreadable } from '../credentials/saved-credential-readability'
import { isSameSpeechEndpoint } from '../../shared/speech/speech-base-url'

type SpeechProvider = { baseUrl: string; model: string; apiKey: string }

const providerSchema = lazyZodSchema(
  () =>
    z.object({
      baseUrl: z.string().catch(''),
      model: z.string().catch(''),
      apiKey: z.string().catch('')
    }) satisfies z.ZodType<SpeechProvider>
)

/** URL, model and key are sealed together so a key can never be sent to a host it wasn't saved for. */
export function createSpeechProviderFileStore({
  transcriptionUrl,
  ...file
}: {
  fileName: string
  envelopePrefix: string
  providerLabel: string
  /** Throws on a base URL that can't be used. */
  transcriptionUrl: (baseUrl: string) => string
}) {
  const store = createEncryptedApiKeyFileStore({ ...file, logScope: 'speech' })

  async function read(): Promise<SpeechProvider | null> {
    // The store caches what it read; another process (desktop vs orca serve) may have removed the file since.
    const raw = (await store.has()) ? await store.read() : null
    return raw === null ? null : providerSchema.parse(JSON.parse(raw))
  }

  async function savedKeyFor(baseUrl: string): Promise<string> {
    try {
      const saved = await read()
      return saved !== null && isSameSpeechEndpoint(transcriptionUrl, saved.baseUrl, baseUrl)
        ? saved.apiKey
        : ''
    } catch {
      // An unreadable saved provider has no key worth keeping.
      return ''
    }
  }

  return {
    has: store.has,
    clear: store.clear,
    envelopeFile: store.envelopeFile,
    read,

    /** Headless hosts may not open a desktop-sealed file; checks the disk quietly, since readiness is polled. */
    canRead: async (): Promise<boolean> =>
      (await store.has()) && (await savedCredentialUnreadable(store.envelopeFile())) === undefined,

    summarize: async (): Promise<
      (Omit<SpeechProvider, 'apiKey'> & { hasApiKey: boolean }) | null
    > => {
      const provider = await read()
      return provider
        ? { baseUrl: provider.baseUrl, model: provider.model, hasApiKey: provider.apiKey !== '' }
        : null
    },

    /** A blank key keeps the saved one only while the base URL reaches the same endpoint. */
    resolveInput: async (input: SpeechProvider): Promise<SpeechProvider> => {
      const baseUrl = input.baseUrl.trim()
      const model = input.model.trim()
      transcriptionUrl(baseUrl)
      if (!model) {
        throw new Error('Enter the model name the provider expects')
      }
      return { baseUrl, model, apiKey: input.apiKey.trim() || (await savedKeyFor(baseUrl)) }
    },

    save: (provider: SpeechProvider): Promise<void> => store.save(JSON.stringify(provider))
  }
}
