import { z } from 'zod'
import { lazyZodSchema } from '../../../shared/schema/lazy-zod-schema'
import type { SecretStore } from '../../../shared/secure-storage/secret-store'
import { requireEncryptedSecretStore } from '../../credentials/project-secrets/project-secret-sealing'

export type SecretScope = {
  orgId: string
  /** Null for the organisation's own secret. */
  projectId: string | null
  environment: 'staging' | 'production' | null
  name: string
}

export class CannotSealError extends Error {
  constructor() {
    super('The operating system cannot seal secrets on this computer.')
  }
}

const SealedContent = lazyZodSchema(() =>
  z.tuple([z.string(), z.string().nullable(), z.string().nullable(), z.string(), z.string()])
)

// Orca also accepts a key file beside the data; that is not sealed by the operating system.
function osSecretStore(): SecretStore {
  try {
    const store = requireEncryptedSecretStore()
    if (store.describeSealing?.().kind === 'os-keychain') {
      return store
    }
  } catch {
    // Same answer whatever the cause.
  }
  throw new CannotSealError()
}

export function canSealSecrets(): boolean {
  try {
    osSecretStore()
    return true
  } catch {
    return false
  }
}

export async function sealSecret(scope: SecretScope, value: string): Promise<string> {
  const store = osSecretStore()
  const { orgId, projectId, environment, name } = scope
  const content = JSON.stringify([orgId, projectId, environment, name, value])
  // One format, because the window's process and the backend's both open these.
  const sealed = store.encryptStringAsync
    ? await store.encryptStringAsync(content, 'electron-sync')
    : store.encryptString(content)
  return sealed.toString('base64')
}

/** Throws when the value was sealed for another organisation, app, environment or name. */
export async function openSecret(scope: SecretScope, sealed: string): Promise<string> {
  const store = osSecretStore()
  const cipher = Buffer.from(sealed, 'base64')
  const content = store.decryptStringAsync
    ? await store.decryptStringAsync(cipher, 'electron-sync')
    : store.decryptString(cipher)
  const parsed = SealedContent.safeParse(parseJson(content))
  const { orgId, projectId, environment, name } = scope
  const belongs = [orgId, projectId, environment, name].every(
    (part, index) => parsed.data?.[index] === part
  )
  if (!parsed.data || !belongs) {
    throw new Error('A sealed secret does not belong to the place it is kept in.')
  }
  return parsed.data[4]
}

// A parse error quotes its input, which is the value.
function parseJson(content: string): unknown {
  try {
    return JSON.parse(content)
  } catch {
    return null
  }
}
