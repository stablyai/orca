import { getSecretStore, hasSecretStore } from '#shared/secure-storage/secret-store'
import {
  PROTECTED_SECRET_SLOT,
  sshPtyOwnerLeaseSecretSlot,
  type ProtectedSecretCiphertext,
  type ProtectedSecretPersistence,
  type ProtectedSecretPlaintext
} from '../../../credentials/protected-secret-persistence'
import {
  ENCRYPTED_SSH_PTY_OWNER_LEASE_MAX_LENGTH,
  normalizeSshPtyConsumerRecovery
} from '../../leasing-ssh-ptys/ssh-normalization'
import {
  isLegacyPlaintextOpenCodeGoApiKey,
  LEGACY_OPENCODE_GO_API_KEY_SLOT
} from './legacy-opencode-go-api-key-migration'
import { isPlainRecord } from '#shared/validation/plain-record'

export type ProfileSecretsForHydration = {
  unseals: ProtectedSecretCiphertext[]
  seals: ProtectedSecretPlaintext[]
}

/** Collect every protected secret slot Store load will unseal or seal synchronously. */
export function collectProfileSecretsForHydration(rawState: unknown): ProfileSecretsForHydration {
  const unseals: ProtectedSecretCiphertext[] = []
  const seals: ProtectedSecretPlaintext[] = []
  if (!isPlainRecord(rawState)) {
    return { unseals, seals }
  }
  const settings = isPlainRecord(rawState.settings) ? rawState.settings : null
  if (settings) {
    if (typeof settings.opencodeSessionCookie === 'string' && settings.opencodeSessionCookie) {
      unseals.push({
        slot: PROTECTED_SECRET_SLOT.opencodeSessionCookie,
        ciphertext: settings.opencodeSessionCookie
      })
    }
    if (typeof settings.httpProxyUrl === 'string' && settings.httpProxyUrl) {
      unseals.push({
        slot: PROTECTED_SECRET_SLOT.httpProxyUrl,
        ciphertext: settings.httpProxyUrl
      })
    }
    if (typeof settings.matterToken === 'string' && settings.matterToken) {
      unseals.push({
        slot: PROTECTED_SECRET_SLOT.matterToken,
        ciphertext: settings.matterToken
      })
    }
    if (
      typeof settings.opencodeGoApiKey === 'string' &&
      settings.opencodeGoApiKey &&
      isLegacyPlaintextOpenCodeGoApiKey(settings.opencodeGoApiKey)
    ) {
      seals.push({
        slot: LEGACY_OPENCODE_GO_API_KEY_SLOT,
        plaintext: settings.opencodeGoApiKey
      })
    }
  }
  const ui = isPlainRecord(rawState.ui) ? rawState.ui : null
  if (ui && typeof ui.browserKagiSessionLink === 'string' && ui.browserKagiSessionLink) {
    unseals.push({
      slot: PROTECTED_SECRET_SLOT.browserKagiSessionLink,
      ciphertext: ui.browserKagiSessionLink
    })
  }
  if (Array.isArray(rawState.sshPtyConsumerRecoveries)) {
    for (const entry of rawState.sshPtyConsumerRecoveries) {
      const normalized = normalizeSshPtyConsumerRecovery(
        entry,
        ENCRYPTED_SSH_PTY_OWNER_LEASE_MAX_LENGTH
      )
      if (normalized?.ownerLease) {
        unseals.push({
          slot: sshPtyOwnerLeaseSecretSlot(normalized.targetId),
          ciphertext: normalized.ownerLease
        })
      }
    }
  }
  return { unseals, seals }
}

/**
 * Hydrate protected profile secrets asynchronously ahead of synchronous Store construction.
 * Returns any JSON object parsed from `serializedState` so Store does not parse it twice.
 */
export async function hydrateProfileSecretsForLoad(
  protectedSecrets: Pick<ProtectedSecretPersistence, 'unsealAhead' | 'sealAhead'>,
  parsedState: Record<string, unknown> | undefined,
  serializedState?: string
): Promise<Record<string, unknown> | undefined> {
  if (!hasSecretStore()) {
    return parsedState
  }
  const store = getSecretStore()
  if (!store.decryptStringAsync && !store.encryptStringAsync) {
    return parsedState
  }
  let target: Record<string, unknown> | undefined = parsedState
  if (target === undefined && typeof serializedState === 'string') {
    try {
      const parsed: unknown = JSON.parse(serializedState)
      target = isPlainRecord(parsed) ? parsed : undefined
    } catch {
      return undefined
    }
  }
  if (target === undefined) {
    return undefined
  }
  const { unseals, seals } = collectProfileSecretsForHydration(target)
  const pending: Promise<void>[] = []
  if (unseals.length > 0 && store.decryptStringAsync) {
    const unsealing = protectedSecrets.unsealAhead(unseals)
    if (unsealing) {
      pending.push(unsealing)
    }
  }
  if (seals.length > 0 && store.encryptStringAsync) {
    const sealing = protectedSecrets.sealAhead(seals)
    if (sealing) {
      pending.push(sealing)
    }
  }
  if (pending.length > 0) {
    await Promise.all(pending)
  }
  return target
}
