import { inCredentialFileOrder } from './credential-file-io'
import { readFile } from 'node:fs/promises'
import type { IntegrationCredentialService } from '#shared/secure-storage/integration-credential-errors'
import {
  CredentialDecryptionError,
  credentialFileHasContent,
  readStoredCredentialToken
} from './integration-credential-file'
import {
  createIntegrationStateFileCache,
  type IntegrationStateFileCache
} from './integration-state-file-cache'

/** `unchecked`: the check failed, so this state is not kept; `mayExist` still counts it. */
type TokenFileState = { present: boolean; unchecked?: true; token?: string; error?: string }
const MAX_CREDENTIAL_ENTRIES = 128

export function createIntegrationTokenFileCache(args: {
  service: IntegrationCredentialService
  filePath: (id: string) => string
}) {
  const entries = new Map<string, IntegrationStateFileCache<TokenFileState>>()
  const readingEntries = new Map<string, IntegrationStateFileCache<TokenFileState>>()
  const entryFor = (id: string): IntegrationStateFileCache<TokenFileState> => {
    let entry = readingEntries.get(id) ?? entries.get(id)
    if (!entry) {
      entry = createIntegrationStateFileCache<TokenFileState>({
        filePath: () => args.filePath(id),
        readFromDisk: async (stats) =>
          stats === undefined
            ? { present: await credentialFileHasContent(args.filePath(id)), unchecked: true }
            : { present: stats !== null && stats.size > 0n }
      })
    }
    entries.delete(id)
    entries.set(id, entry)
    while (entries.size > MAX_CREDENTIAL_ENTRIES) {
      const oldest = entries.keys().next().value
      if (oldest === undefined) {
        break
      }
      entries.delete(oldest)
    }
    return entry
  }
  const stateFor = (id: string) => entryFor(id).get()
  async function readToken(id: string, force = true): Promise<string | null> {
    // Stamp before decrypting so a concurrent rotation cannot pin older bytes as current.
    const state = await stateFor(id)
    if (state.token !== undefined) {
      return state.token
    }
    if (!force || !state.present) {
      return null
    }
    try {
      const token = await readStoredCredentialToken(args.service, await readFile(args.filePath(id)))
      if (state.unchecked) {
        return token
      }
      const after = await stateFor(id)
      if (after.unchecked) {
        return token
      }
      if (after !== state) {
        return await readToken(id, force)
      }
      state.token = token ?? undefined
      state.error = undefined
      return token
    } catch (error) {
      if (!state.unchecked) {
        const after = await stateFor(id)
        if (!after.unchecked && after !== state) {
          return await readToken(id, force)
        }
        if (!after.unchecked && error instanceof CredentialDecryptionError) {
          state.error = error.message
        }
      }
      if (error instanceof CredentialDecryptionError) {
        throw error
      }
      return null
    }
  }
  return {
    async has(id: string): Promise<boolean> {
      return inCredentialFileOrder(
        `${args.filePath(id)}.mutation`,
        async () => (await stateFor(id)).present
      )
    },
    async mayExist(id: string): Promise<boolean> {
      return inCredentialFileOrder(`${args.filePath(id)}.mutation`, async () => {
        const state = await stateFor(id)
        return state.present || state.unchecked === true
      })
    },
    read(id: string, force = true): Promise<string | null> {
      return inCredentialFileOrder(`${args.filePath(id)}.mutation`, async () => {
        readingEntries.set(id, entryFor(id))
        try {
          return await readToken(id, force)
        } finally {
          readingEntries.delete(id)
        }
      })
    },
    async error(id: string): Promise<string | undefined> {
      return inCredentialFileOrder(
        `${args.filePath(id)}.mutation`,
        async () => (await stateFor(id)).error
      )
    },
    /** False, changing nothing, for a late verdict on a credential that was replaced since. */
    async setError(
      id: string,
      owns: (token: string) => boolean,
      error: string | undefined
    ): Promise<boolean> {
      return inCredentialFileOrder(`${args.filePath(id)}.mutation`, async () => {
        const state = await stateFor(id)
        const owned = state.token !== undefined && owns(state.token)
        if (owned) {
          state.error = error
        }
        return owned
      })
    },
    forget(id: string): void {
      readingEntries.get(id)?.invalidate()
      entries.delete(id)
    },
    clear(): void {
      for (const entry of readingEntries.values()) {
        entry.invalidate()
      }
      entries.clear()
    }
  }
}
