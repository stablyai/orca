import { z } from 'zod'
import { withFileTransactionLock } from '../filesystem/file-transaction-lock'
import { unwatchFile, watchFile, type Stats } from 'node:fs'
import {
  abortOnEndpointProfilesChange,
  bumpEndpointProfilesRevision,
  endpointProfilesRevision
} from './endpoint-profiles-revision'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'
import {
  ENDPOINT_PROFILE_AGENTS,
  ENDPOINT_PROFILE_PROTOCOLS,
  type EndpointProfile,
  type EndpointProfileSummary
} from '#shared/endpoint-profiles/endpoint-profile-types'

// Profiles are sealed together with their keys, so a key can never be paired with another host's URL.
const store = createEncryptedApiKeyFileStore({
  fileName: 'endpoint-profiles.enc',
  envelopePrefix: 'orca-endpoint-profiles:v1:',
  providerLabel: 'Endpoint profiles',
  logScope: 'endpoint-profiles'
})

export const endpointProfilesEnvelopeFile = store.envelopeFile
export const endpointProfilesProtection = store.protection

const KEY_HINT_MIN_LENGTH = 16
// Polled only while a caller waits, so another Orca process's change stops that wait within this.
const PROFILE_FILE_POLL_MS = 1_000

/** Aborts on the next profile change from any process sharing this profile file: one made here,
 *  or the file changing under another Orca process's write. `dispose` stops watching. */
export function abortOnEndpointProfilesChangeAnywhere(): {
  signal: AbortSignal
  dispose: () => void
} {
  const local = abortOnEndpointProfilesChange(endpointProfilesRevision())
  const { path } = store.envelopeFile()
  const changed = (current: Stats, previous: Stats): void => {
    if (current.mtimeMs !== previous.mtimeMs || current.size !== previous.size) {
      bumpEndpointProfilesRevision()
    }
  }
  watchFile(path, { interval: PROFILE_FILE_POLL_MS, persistent: false }, changed)
  return {
    signal: local.signal,
    dispose: () => {
      unwatchFile(path, changed)
      local.dispose()
    }
  }
}

const sealedProfilesSchema = lazyZodSchema(() =>
  z.object({
    profiles: z.array(
      z.object({
        id: z.string(),
        label: z.string(),
        protocol: z.enum(ENDPOINT_PROFILE_PROTOCOLS),
        baseUrl: z.string(),
        apiKey: z.string(),
        models: z.array(z.string()).optional(),
        presetId: z.string().optional(),
        agents: z.array(z.enum(ENDPOINT_PROFILE_AGENTS)),
        defaultModel: z.string().optional(),
        allowAutomations: z.boolean().optional()
      })
    )
  })
)

let pendingWrite: Promise<unknown> = Promise.resolve()

export async function readEndpointProfiles(): Promise<EndpointProfile[]> {
  // The store caches what it read; another process (desktop vs orca serve) may have removed the file since.
  const raw = (await store.has()) ? await store.read() : null
  return raw === null ? [] : sealedProfilesSchema.parse(JSON.parse(raw)).profiles
}

/** Serializes read-modify-write in this process and, by file lock, across Orca processes sharing ~/.orca. */
export function changeEndpointProfiles(
  change: (profiles: EndpointProfile[]) => EndpointProfile[]
): Promise<EndpointProfile[]> {
  const run = pendingWrite.then(async () => {
    return withFileTransactionLock(store.envelopeFile().path, async () => {
      const next = change(await readEndpointProfiles())
      await (next.length === 0 ? store.clear() : store.save(JSON.stringify({ profiles: next })))
      bumpEndpointProfilesRevision()
      return next
    })
  })
  pendingWrite = run.catch(() => undefined)
  return run
}

export function summarizeEndpointProfile(profile: EndpointProfile): EndpointProfileSummary {
  const { apiKey, ...rest } = profile
  return {
    ...rest,
    keyHint:
      apiKey.length >= KEY_HINT_MIN_LENGTH ? `${apiKey.slice(0, 3)}…${apiKey.slice(-4)}` : null
  }
}
