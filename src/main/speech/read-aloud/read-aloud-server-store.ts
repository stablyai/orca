import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import { createEncryptedApiKeyFileStore } from '../../credentials/encrypted-api-key-file-store'
import {
  isSameOpenAiCompatibleSpeechEndpoint,
  openAiCompatibleSpeechUrl
} from '../../../shared/speech/openai-compatible-endpoint'
import type {
  ReadAloudServerSetResult,
  ReadAloudServerStatus
} from '../../../shared/speech/read-aloud/read-aloud-params'
import type { SecretAtRestProtection } from '../../../shared/secure-storage/secret-at-rest-protection'
import {
  refuseCredentialSealedElsewhere,
  savedCredentialUnreadable
} from '../../credentials/saved-credential-readability'
import { ReadAloudSynthesisError, synthesizeReadAloudClip } from './read-aloud-synthesis-client'

/** The host's text-to-speech provider. `apiKey` is '' for a keyless local server. */
export type ReadAloudServer = { baseUrl: string; model: string; voice: string; apiKey: string }

// URL, model, voice and key are sealed together so a key is only ever sent to the endpoint it was saved for.
const store = createEncryptedApiKeyFileStore({
  fileName: 'speech-read-aloud-server.enc',
  envelopePrefix: 'orca-speech-read-aloud-server:v1:',
  providerLabel: 'Read-aloud server',
  logScope: 'speech'
})

const providerSchema = lazyZodSchema(
  () =>
    z.object({
      baseUrl: z.string().catch(''),
      model: z.string().catch(''),
      voice: z.string().catch(''),
      apiKey: z.string().catch('')
    }) satisfies z.ZodType<ReadAloudServer>
)

const UNCONFIGURED: ReadAloudServerStatus = {
  configured: false,
  unreadable: null,
  baseUrl: null,
  model: null,
  voice: null,
  hasApiKey: false,
  protection: null
}

// A removal supersedes a save still waiting on its test.
let removals = 0

// Short, so the check costs one quick request.
const TEST_PHRASE = 'Ready.'

export async function readReadAloudServer(): Promise<ReadAloudServer | null> {
  // The store caches what it read; another process (desktop vs orca serve) may have removed the file since.
  const raw = (await store.has()) ? await store.read() : null
  return raw === null ? null : providerSchema.parse(JSON.parse(raw))
}

export async function getReadAloudServerStatus(): Promise<ReadAloudServerStatus> {
  if (!(await store.has())) {
    return UNCONFIGURED
  }
  const unreadable = await savedCredentialUnreadable(store.envelopeFile())
  if (unreadable) {
    return { ...UNCONFIGURED, configured: true, unreadable }
  }
  const provider = await readReadAloudServer().catch(() => null)
  if (!provider) {
    return { ...UNCONFIGURED, configured: true, unreadable: 'unreadable' }
  }
  return statusOf(provider, await store.protection())
}

/**
 * Says a test phrase before saving. A server that answers with an error or with audio that isn't
 * mp3 is refused; one that never answers is saved (like the dictation provider) and reported.
 */
export async function saveVerifiedReadAloudServer(input: {
  baseUrl: string
  model: string
  voice: string
  apiKey?: string
}): Promise<ReadAloudServerSetResult> {
  // Overwriting another app's seal would silently break its read aloud and drop its key.
  if ((await savedCredentialUnreadable(store.envelopeFile())) === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere('voice server')
  }
  const removedBefore = removals
  const provider = await resolveReadAloudServer(input)
  const reachable = await testReadAloudServer(provider)
  if (removals !== removedBefore) {
    throw new Error('The voice server was removed while it was being tested, so it was not saved.')
  }
  await store.save(JSON.stringify(provider))
  return { ...statusOf(provider, await store.protection()), reachable }
}

export async function clearReadAloudServer(): Promise<ReadAloudServerStatus> {
  removals += 1
  await store.clear()
  return UNCONFIGURED
}

/** A missing key keeps the saved one only while the base URL reaches the same endpoint. */
async function resolveReadAloudServer(input: {
  baseUrl: string
  model: string
  voice: string
  apiKey?: string
}): Promise<ReadAloudServer> {
  const baseUrl = input.baseUrl.trim()
  // Throws a user-facing message for a malformed URL, before anything is sent or saved.
  openAiCompatibleSpeechUrl(baseUrl)
  return {
    baseUrl,
    model: input.model.trim(),
    voice: input.voice.trim(),
    apiKey: input.apiKey?.trim() || (await savedKeyFor(baseUrl))
  }
}

// A proxy in front of a server that is down answers for it.
const GATEWAY_STATUSES: ReadonlySet<number> = new Set([502, 503, 504])

async function testReadAloudServer(provider: ReadAloudServer): Promise<boolean> {
  try {
    await synthesizeReadAloudClip(provider, TEST_PHRASE)
    return true
  } catch (error) {
    if (!(error instanceof ReadAloudSynthesisError)) {
      throw error
    }
    if (error.code === 'not_audio') {
      throw new Error(
        `${error.message}. Read aloud plays mp3: the server must honor response_format "mp3".`
      )
    }
    // No answer (down, timed out, wrong host, or a proxy saying so): saved, and the caller says so.
    if (
      error.code === 'timeout' ||
      (error.code === 'provider_error' &&
        (!error.httpStatus || GATEWAY_STATUSES.has(error.httpStatus)))
    ) {
      return false
    }
    if (error.code === 'clip_too_large') {
      throw new Error('The voice server answered the test phrase with a clip too large to play.')
    }
    throw new Error(`The voice server refused the test phrase: ${error.message}`)
  }
}

function statusOf(
  provider: ReadAloudServer,
  protection: SecretAtRestProtection | null
): ReadAloudServerStatus {
  return {
    configured: true,
    unreadable: null,
    baseUrl: provider.baseUrl,
    model: provider.model,
    voice: provider.voice,
    hasApiKey: provider.apiKey !== '',
    protection: provider.apiKey !== '' ? protection : null
  }
}

async function savedKeyFor(baseUrl: string): Promise<string> {
  try {
    const saved = await readReadAloudServer()
    return saved !== null && isSameOpenAiCompatibleSpeechEndpoint(saved.baseUrl, baseUrl)
      ? saved.apiKey
      : ''
  } catch {
    // An unreadable saved provider has no key worth keeping.
    return ''
  }
}
