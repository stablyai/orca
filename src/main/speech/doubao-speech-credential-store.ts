import { z } from 'zod'
import type {
  DoubaoSpeechCredentials,
  DoubaoSpeechCredentialsSummary
} from '../../shared/speech/speech-types'
import { lazyZodSchema } from '../../shared/schema/lazy-zod-schema'
import {
  refuseCredentialSealedElsewhere,
  savedCredentialUnreadable
} from '../credentials/saved-credential-readability'
import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'

const store = createEncryptedApiKeyFileStore({
  fileName: 'doubao-speech-credentials.enc',
  envelopePrefix: 'orca-doubao-speech:v1:',
  providerLabel: 'Doubao speech',
  logScope: 'speech'
})

const credentialsSchema = lazyZodSchema(
  () =>
    z.object({
      authMode: z.enum(['api-key', 'app-token']),
      apiKey: z.string().max(4096).optional().default(''),
      appKey: z.string().max(4096).optional().default(''),
      accessKey: z.string().max(4096).optional().default(''),
      resourceId: z
        .string()
        .trim()
        .max(200)
        .regex(/^[A-Za-z0-9._-]*$/)
        .optional()
        .default('')
    }) satisfies z.ZodType<DoubaoSpeechCredentials>
)

export const hasDoubaoSpeechCredentials = store.has
export const clearDoubaoSpeechCredentials = store.clear
export const doubaoSpeechCredentialEnvelopeFile = store.envelopeFile

export async function readDoubaoSpeechCredentials(): Promise<DoubaoSpeechCredentials | null> {
  const raw = (await store.has()) ? await store.read() : null
  if (raw === null) {
    return null
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(raw)
  } catch {
    throw new Error('Saved Doubao speech credentials are invalid')
  }
  const result = credentialsSchema.safeParse(parsed)
  if (!result.success) {
    throw new Error('Saved Doubao speech credentials are invalid')
  }
  return result.data
}

export async function resolveDoubaoSpeechCredentialInput(
  input: unknown
): Promise<DoubaoSpeechCredentials> {
  const result = credentialsSchema.safeParse(input)
  if (!result.success) {
    throw new Error(
      result.error.issues.some((issue) => issue.path[0] === 'resourceId')
        ? 'Enter a valid Doubao resource ID'
        : 'Doubao speech credentials are invalid'
    )
  }
  const draft = result.data
  const resourceId = draft.resourceId.trim()
  if (!resourceId || /[\r\n]/.test(resourceId)) {
    throw new Error('Enter a valid Doubao resource ID')
  }
  const unreadable = (await store.has())
    ? await savedCredentialUnreadable(store.envelopeFile())
    : undefined
  if (unreadable === 'sealed-elsewhere') {
    refuseCredentialSealedElsewhere('Doubao credentials')
  }
  const current = await readDoubaoSpeechCredentials().catch(() => null)
  const retain = current?.authMode === draft.authMode ? current : null
  const credentials: DoubaoSpeechCredentials =
    draft.authMode === 'api-key'
      ? {
          authMode: 'api-key',
          apiKey: draft.apiKey.trim() || retain?.apiKey || '',
          appKey: '',
          accessKey: '',
          resourceId
        }
      : {
          authMode: 'app-token',
          apiKey: '',
          appKey: draft.appKey.trim() || retain?.appKey || '',
          accessKey: draft.accessKey.trim() || retain?.accessKey || '',
          resourceId
        }
  if (
    (credentials.authMode === 'api-key' && !credentials.apiKey) ||
    (credentials.authMode === 'app-token' && (!credentials.appKey || !credentials.accessKey))
  ) {
    throw new Error(
      credentials.authMode === 'api-key'
        ? 'Enter a Doubao API key'
        : 'Enter the Doubao App ID and access token'
    )
  }
  if (/[\r\n]/.test(credentials.apiKey + credentials.appKey + credentials.accessKey)) {
    throw new Error('Doubao credentials are invalid')
  }
  if (credentials.authMode === 'api-key') {
    credentials.appKey = ''
    credentials.accessKey = ''
  } else {
    credentials.apiKey = ''
  }
  return credentials
}

export async function saveDoubaoSpeechCredentials(
  credentials: DoubaoSpeechCredentials
): Promise<void> {
  await store.save(JSON.stringify(credentials))
}

export async function summarizeDoubaoSpeechCredentials(): Promise<DoubaoSpeechCredentialsSummary | null> {
  const credentials = await readDoubaoSpeechCredentials()
  return credentials
    ? {
        authMode: credentials.authMode,
        resourceId: credentials.resourceId,
        configured: true
      }
    : null
}

export async function canReadDoubaoSpeechCredentials(): Promise<boolean> {
  return (
    (await store.has()) && (await savedCredentialUnreadable(store.envelopeFile())) === undefined
  )
}

export async function getDoubaoSpeechCredentialsProtection() {
  return store.protection()
}
