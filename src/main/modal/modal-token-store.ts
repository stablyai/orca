// The user's Modal API token, encrypted in ~/.orca on the host that runs the `modal` command.
import { z } from 'zod'
import type { ModalToken } from '#shared/modal/modal-connection'
import { lazyZodSchema } from '#shared/schema/lazy-zod-schema'
import { createEncryptedApiKeyFileStore } from '../credentials/encrypted-api-key-file-store'

const store = createEncryptedApiKeyFileStore({
  fileName: 'modal-token.enc',
  envelopePrefix: 'orca-modal-token:v1:',
  providerLabel: 'Modal',
  logScope: 'modal'
})

const StoredToken = lazyZodSchema(() =>
  z.object({ tokenId: z.string().min(1), tokenSecret: z.string().min(1) })
)

export const clearModalToken = store.clear
export const modalTokenProtection = store.protection
/** For orcad's migration, which seals a token a headless server saved in plaintext. */
export const modalTokenEnvelopeFile = store.envelopeFile

/** The id and secret are saved as one value so they cannot be paired with the wrong half. */
export function saveModalToken(token: ModalToken): Promise<void> {
  return store.save(JSON.stringify({ tokenId: token.tokenId, tokenSecret: token.tokenSecret }))
}

/** The token, or null when none is saved; throws when it's saved but can't be decrypted. */
export async function readModalToken(): Promise<ModalToken | null> {
  const raw = await store.read()
  if (raw === null) {
    return null
  }
  let parsed: unknown = null
  try {
    parsed = JSON.parse(raw)
  } catch {}
  const token = StoredToken.safeParse(parsed)
  if (!token.success) {
    throw new Error('Modal token could not be read')
  }
  return token.data
}
