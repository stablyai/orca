import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'
import { savedCredentialUnreadable } from '../credentials/saved-credential-readability'
import {
  DEFAULT_SONIOX_REGION,
  isSonioxRegion,
  type SonioxRegion
} from '../../shared/speech/soniox-region'

const store = createEncryptedApiKeyFileStore({
  fileName: 'soniox-speech-key.enc',
  envelopePrefix: 'orca-soniox-speech:v1:',
  providerLabel: 'Soniox',
  logScope: 'speech'
})

export type SonioxSpeechCredential = { apiKey: string; region: SonioxRegion }

export const hasSonioxSpeechApiKey = store.has
export const clearSonioxSpeechApiKey = store.clear
export const getSonioxSpeechApiKeyProtection = store.protection
export const sonioxSpeechApiKeyEnvelopeFile = store.envelopeFile

// The region is sealed with the key so the key is only ever sent to the region it was saved for.
export async function saveSonioxSpeechApiKey(apiKey: string, region: SonioxRegion): Promise<void> {
  const trimmed = apiKey.trim()
  if (!trimmed) {
    throw new Error('Soniox API key is required')
  }
  await store.save(JSON.stringify({ apiKey: trimmed, region }))
}

/** Keys saved before regions were a bare string, meant for the global endpoint. */
export function parseSonioxSpeechCredential(raw: string): SonioxSpeechCredential {
  if (raw.startsWith('{')) {
    try {
      const parsed: unknown = JSON.parse(raw)
      if (parsed && typeof parsed === 'object') {
        const { apiKey, region } = parsed as Record<string, unknown>
        return {
          apiKey: typeof apiKey === 'string' ? apiKey : '',
          region: isSonioxRegion(region) ? region : DEFAULT_SONIOX_REGION
        }
      }
    } catch {
      // Not JSON after all; treat it as a bare key.
    }
  }
  return { apiKey: raw, region: DEFAULT_SONIOX_REGION }
}

export async function readSonioxSpeechCredential(): Promise<SonioxSpeechCredential> {
  // The store caches what it read; another process (desktop vs orca serve) may have removed the file since.
  const raw = (await store.has()) ? await store.read() : null
  const credential = raw ? parseSonioxSpeechCredential(raw) : null
  if (!credential?.apiKey) {
    throw new Error('Soniox API key is not configured')
  }
  return credential
}

/** The saved key's region, for the settings row; null without a readable key. */
export async function readSonioxSpeechRegion(): Promise<SonioxRegion | null> {
  try {
    return (await readSonioxSpeechCredential()).region
  } catch {
    return null
  }
}

/** Headless hosts may not open a desktop-sealed file; checks the disk quietly, since readiness is polled. */
export async function canReadSonioxSpeechApiKey(): Promise<boolean> {
  return (
    (await store.has()) && (await savedCredentialUnreadable(store.envelopeFile())) === undefined
  )
}
