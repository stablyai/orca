import { agentCliPolicyModeSchema } from '../../../shared/topo-profiles/topo-cloud-team-policy-schema'
import { getSecretStore, type SecretStore } from '../../../shared/secure-storage/secret-store'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { allowsPlaintextTopoCloudSession } from '../cloud-auth/profile-cloud-auth-config'
import type { TopoCloudSession, TopoCloudSessionReadResult } from './profile-cloud-session-store'
import type { TopoCloudOrgSummary } from '../../../shared/topo-profiles/topo-profiles'

// topod's host-key seal gets its own tag so a data folder shared with a desktop fails clearly, not as a decrypt error.
type SealedSessionFormat = 'electron-safe-storage-v1' | 'topod-host-key-v1'

export function sealedSessionFormat(secrets: SecretStore): SealedSessionFormat {
  return secrets.describeSealing?.().kind === 'host-key'
    ? 'topod-host-key-v1'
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
  session: TopoCloudSession
}

function isObject(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isTopoCloudSession(value: unknown): value is TopoCloudSession {
  if (!isObject(value) || !isObject(value.capabilities) || !isObject(value.capabilities.flags)) {
    return false
  }
  if (value.organizations !== undefined && !isTopoCloudOrganizations(value.organizations)) {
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

function isTopoCloudOrganizations(value: unknown): value is TopoCloudOrgSummary[] {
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

export function decodeStoredTopoCloudSession(contents: string): TopoCloudSessionReadResult {
  const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
  const parsed: unknown = JSON.parse(contents)
  if (!isObject(parsed) || parsed.version !== 1) {
    return {
      status: 'decrypt-failed',
      persistence: 'none',
      error: translate(
        'topoProfiles.session.errors.unsupportedFormat',
        'Unsupported session format.'
      )
    }
  }
  if (parsed.format === 'electron-safe-storage-v1' || parsed.format === 'topod-host-key-v1') {
    const secrets = getSecretStore()
    if (parsed.format !== sealedSessionFormat(secrets)) {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error:
          parsed.format === 'topod-host-key-v1'
            ? translate(
                'topoProfiles.session.errors.savedByHeadlessServer',
                "This Topo account sign-in was saved by Topo's headless server. Sign in again here."
              )
            : translate(
                'topoProfiles.session.errors.savedByDesktopApp',
                'This Topo account sign-in was saved by the Topo app. Sign in again on this server.'
              )
      }
    }
    if (!secrets.isEncryptionAvailable()) {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error: translate(
          'topoProfiles.session.errors.osEncryptionUnavailable',
          'OS-backed encryption is unavailable.'
        )
      }
    }
    if (typeof parsed.ciphertext !== 'string') {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error: translate(
          'topoProfiles.session.errors.invalidSavedSession',
          'Invalid saved session.'
        )
      }
    }
    const decrypted = secrets.decryptString(Buffer.from(parsed.ciphertext, 'base64'))
    const session: unknown = JSON.parse(decrypted)
    if (!isTopoCloudSession(session)) {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error: translate(
          'topoProfiles.session.errors.invalidSavedSession',
          'Invalid saved session.'
        )
      }
    }
    return { status: 'found', session, persistence: 'encrypted' }
  }
  if (parsed.format === 'dev-plaintext-v1' && allowsPlaintextTopoCloudSession()) {
    if (!isTopoCloudSession(parsed.session)) {
      return {
        status: 'decrypt-failed',
        persistence: 'none',
        error: translate(
          'topoProfiles.session.errors.invalidSavedSession',
          'Invalid saved session.'
        )
      }
    }
    return { status: 'found', session: parsed.session, persistence: 'dev-plaintext' }
  }
  return {
    status: 'decrypt-failed',
    persistence: 'none',
    error: translate('topoProfiles.session.errors.unsafeFormat', 'Unsafe session format.')
  }
}
