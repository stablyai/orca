import { agentCliPolicyModeSchema } from '../../../shared/orca-profiles/orca-cloud-team-policy-schema'
import { getSecretStore, type SecretStore } from '../../../shared/secure-storage/secret-store'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { allowsPlaintextOrcaCloudSession } from '../cloud-auth/profile-cloud-auth-config'
import type { OrcaCloudSession, OrcaCloudSessionReadResult } from './profile-cloud-session-store'
import type { OrcaCloudOrgSummary } from '../../../shared/orca-profiles/orca-profiles'
import { decryptOrOpenLegacySync } from '../../credentials/legacy-orca-safe-storage'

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

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOrcaCloudSession(value: unknown): value is OrcaCloudSession {
  if (!isObject(value) || !isObject(value.capabilities) || !isObject(value.capabilities.flags)) {
    return false
  }
  if (value.organizations !== undefined && !isOrcaCloudOrganizations(value.organizations)) {
    return false
  }
  if (
    value.identity !== undefined &&
    !(
      isObject(value.identity) &&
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
  if (isObject(caps.teamPolicy) && 'agentCliUpdateMode' in caps.teamPolicy) {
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
    if (!isObject(organization)) {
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

export function decodeStoredOrcaCloudSession(contents: string): OrcaCloudSessionReadResult {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const parsed: unknown = JSON.parse(contents)
  if (!isObject(parsed) || parsed.version !== 1) {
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
                "This Quibo account sign-in was saved by Quibo's headless server. Sign in again here."
              )
            : translate(
                'orcaProfiles.session.errors.savedByDesktopApp',
                'This Quibo account sign-in was saved by the Quibo app. Sign in again on this server.'
              )
      }
    }
    if (!secrets.isEncryptionAvailable()) {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error: translate(
          'orcaProfiles.session.errors.osEncryptionUnavailable',
          'OS-backed encryption is unavailable.'
        )
      }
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
    const cipher = Buffer.from(parsed.ciphertext, 'base64')
    // A session sealed before the Quibo rename opens with the old key; the next sign-in re-seals it.
    const decrypted = decryptOrOpenLegacySync(cipher, () => secrets.decryptString(cipher)).plaintext
    const session: unknown = JSON.parse(decrypted)
    if (!isOrcaCloudSession(session)) {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error: translate(
          'orcaProfiles.session.errors.invalidSavedSession',
          'Invalid saved session.'
        )
      }
    }
    return { status: 'found', session, persistence: 'encrypted' }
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
