import { agentCliPolicyModeSchema } from '../../../shared/orca-profiles/orca-cloud-team-policy-schema'
import {
  getSecretStore,
  type SecretStore,
  type SecretStoreFormat
} from '../../../shared/secure-storage/secret-store'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { allowsPlaintextOrcaCloudSession } from '../cloud-auth/profile-cloud-auth-config'
import type { OrcaCloudSession, OrcaCloudSessionReadResult } from './profile-cloud-session-store'
import type { OrcaCloudOrgSummary } from '../../../shared/orca-profiles/orca-profiles'
import { isPlainRecord } from '../../../shared/validation/plain-record'

// orcad's host-key seal gets its own tag so a data folder shared with a desktop fails clearly, not as a decrypt error.
type SealedSessionFormat = 'electron-safe-storage-v1' | 'orcad-host-key-v1'

export function sealedSessionFormat(secrets: SecretStore): SealedSessionFormat {
  return secrets.describeSealing?.().kind === 'host-key'
    ? 'orcad-host-key-v1'
    : 'electron-safe-storage-v1'
}

export type PersistedEncryptedSession = {
  version: 1
  format: SealedSessionFormat
  savedAt: number
  ciphertext: string
}

export type PersistedPlaintextSession = {
  version: 1
  format: 'dev-plaintext-v1'
  savedAt: number
  session: OrcaCloudSession
}

export function isOrcaCloudSession(value: unknown): value is OrcaCloudSession {
  if (
    !isPlainRecord(value) ||
    !isPlainRecord(value.capabilities) ||
    !isPlainRecord(value.capabilities.flags)
  ) {
    return false
  }
  if (value.organizations !== undefined && !isOrcaCloudOrganizations(value.organizations)) {
    return false
  }
  if (
    value.identity !== undefined &&
    !(
      isPlainRecord(value.identity) &&
      typeof value.identity.userId === 'string' &&
      typeof value.identity.cloudProfileId === 'string'
    )
  ) {
    return false
  }
  const caps = value.capabilities
  if (
    typeof caps.receivedAt !== 'number' ||
    !Number.isFinite(caps.receivedAt) ||
    caps.receivedAt <= 0
  ) {
    delete caps.receivedAt
  }
  if (
    caps.refreshedAtSource !== 'server' ||
    !caps.receivedAt ||
    typeof caps.refreshedAt !== 'number' ||
    caps.refreshedAt <= 0
  ) {
    caps.refreshedAtSource = 'fallback'
  }
  if (isPlainRecord(caps.teamPolicy) && 'agentCliUpdateMode' in caps.teamPolicy) {
    caps.teamPolicy.agentCliUpdateMode = agentCliPolicyModeSchema.parse(
      caps.teamPolicy.agentCliUpdateMode
    )
  }
  return (
    typeof value.accessToken === 'string' &&
    value.accessToken.length > 0 &&
    typeof value.refreshToken === 'string' &&
    value.refreshToken.length > 0 &&
    typeof value.expiresAt === 'number' &&
    Number.isFinite(value.expiresAt) &&
    typeof value.capabilities.refreshedAt === 'number' &&
    Number.isFinite(value.capabilities.refreshedAt)
  )
}

function isOrcaCloudOrganizations(value: unknown): value is OrcaCloudOrgSummary[] {
  if (!Array.isArray(value)) {
    return false
  }
  return value.every((organization) => {
    if (!isPlainRecord(organization)) {
      return false
    }
    return (
      typeof organization.orgId === 'string' &&
      organization.orgId.length > 0 &&
      typeof organization.name === 'string' &&
      organization.name.length > 0 &&
      (organization.role === undefined || typeof organization.role === 'string')
    )
  })
}

function parseDecryptedOrcaCloudSession(
  decrypted: string,
  translate: (key: string, fallback: string) => string
): OrcaCloudSessionReadResult {
  const session: unknown = JSON.parse(decrypted)
  if (!isOrcaCloudSession(session)) {
    return {
      status: 'decrypt-failed',
      persistence: 'none',
      error: translate('orcaProfiles.session.errors.invalidSavedSession', 'Invalid saved session.')
    }
  }
  return { status: 'found', session, persistence: 'encrypted' }
}

function decodeStoredOrcaCloudSessionWith<
  R extends OrcaCloudSessionReadResult | Promise<OrcaCloudSessionReadResult>
>(
  contents: string,
  allowAsync: boolean,
  finish: (
    secrets: SecretStore,
    cipher: Buffer,
    format: SecretStoreFormat | undefined,
    translate: (key: string, fallback: string) => string
  ) => R
): OrcaCloudSessionReadResult | R {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const parsed: unknown = JSON.parse(contents)
  if (!isPlainRecord(parsed) || parsed.version !== 1) {
    return {
      status: 'decrypt-failed',
      persistence: 'none',
      error: translate(
        'orcaProfiles.session.errors.unsupportedFormat',
        'Unsupported session format.'
      )
    }
  }
  if (parsed.format === 'electron-safe-storage-v1' || parsed.format === 'orcad-host-key-v1') {
    const secrets = getSecretStore()
    if (parsed.format !== sealedSessionFormat(secrets)) {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error:
          parsed.format === 'orcad-host-key-v1'
            ? translate(
                'orcaProfiles.session.errors.savedByHeadlessServer',
                "This Orca account sign-in was saved by Orca's headless server. Sign in again here."
              )
            : translate(
                'orcaProfiles.session.errors.savedByDesktopApp',
                'This Orca account sign-in was saved by the Orca app. Sign in again on this server.'
              )
      }
    }
    const format: SecretStoreFormat | undefined =
      allowAsync && secrets.decryptStringAsync && parsed.format === 'electron-safe-storage-v1'
        ? 'electron-sync'
        : undefined
    if (!secrets.isEncryptionAvailable(format)) {
      const error = translate(
        'orcaProfiles.session.errors.osEncryptionUnavailable',
        'OS-backed encryption is unavailable.'
      )
      return format
        ? { status: 'unreadable', persistence: 'none', error, encryptionUnavailable: true }
        : { status: 'decrypt-failed', persistence: 'none', error }
    }
    if (typeof parsed.ciphertext !== 'string') {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error: translate(
          'orcaProfiles.session.errors.invalidSavedSession',
          'Invalid saved session.'
        )
      }
    }
    return finish(secrets, Buffer.from(parsed.ciphertext, 'base64'), format, translate)
  }
  if (parsed.format === 'dev-plaintext-v1' && allowsPlaintextOrcaCloudSession()) {
    if (!isOrcaCloudSession(parsed.session)) {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error: translate(
          'orcaProfiles.session.errors.invalidSavedSession',
          'Invalid saved session.'
        )
      }
    }
    return { status: 'found', session: parsed.session, persistence: 'dev-plaintext' }
  }
  return {
    status: 'decrypt-failed',
    persistence: 'none',
    error: translate('orcaProfiles.session.errors.unsafeFormat', 'Unsafe session format.')
  }
}

export function decodeStoredOrcaCloudSession(contents: string): OrcaCloudSessionReadResult {
  return decodeStoredOrcaCloudSessionWith(contents, false, (secrets, cipher, _format, translate) =>
    parseDecryptedOrcaCloudSession(secrets.decryptString(cipher), translate)
  )
}

/** Uses the secret store's async unseal when offered (desktop backend); normal mode stays synchronous. */
export function decodeStoredOrcaCloudSessionForRead(
  contents: string
): OrcaCloudSessionReadResult | Promise<OrcaCloudSessionReadResult> {
  return decodeStoredOrcaCloudSessionWith(contents, true, (secrets, cipher, format, translate) =>
    secrets.decryptStringAsync
      ? secrets
          .decryptStringAsync(cipher, format)
          .then((decrypted) => parseDecryptedOrcaCloudSession(decrypted, translate))
      : parseDecryptedOrcaCloudSession(secrets.decryptString(cipher), translate)
  )
}
