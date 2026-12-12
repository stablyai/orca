import type { OrcaAccountService } from '../orca-profiles/orca-account-service'
import { getOrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import type { ActiveOrcaProfileState } from '../orca-profiles/profile-index-store'
import {
  getOrcaProfileDataFile,
  getOrcaProfileDirectory,
  getOrcaProfileStateDatabaseFile
} from '../orca-profiles/profile-storage-paths'
import { runWithFreshOrcaCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-refresh'
import { takeCloudSessionTicket } from '../orca-profiles/cloud-session/profile-cloud-session-owner'
import {
  ORCA_PROFILE_INDEX_SCHEMA_VERSION,
  type OrcaProfileAuthStatus,
  type OrcaProfileCloudSummary,
  type OrcaProfileSummary
} from '../../shared/orca-profiles/orca-profiles'
import { isManagedAuthBlocked } from '../../shared/orca-profiles/orca-managed-auth-gate'
import {
  isOrcaCloudTeamFeatureBlocked,
  ORCA_CLOUD_TEAM_POLICY_FLAGS
} from '../../shared/orca-profiles/orca-cloud-team-policy'
import { SettingsSyncRequestError } from './settings-sync-client'
import { SettingsSyncAbortedError } from './settings-sync-status-and-errors'

export type ConnectedCloudContext = {
  readonly ok: true
  readonly userId: string
  readonly active: ActiveOrcaProfileState
  readonly cloudConfig: { apiBaseUrl: string }
  readonly ticketGeneration: number
  readonly accountEpoch: number
}

export type SettingsSyncSessionHost = {
  readonly orcaAccount: Pick<OrcaAccountService, 'getAuthStatus'>
  readonly userDataPath: string
  readonly isPackaged?: boolean
  readonly getAccountEpoch: () => number
  readonly isActionEpochStale?: () => boolean
  readonly isSigningOut?: () => boolean
  readonly isDisposed: () => boolean
}

function buildActiveProfileFromAuth(
  auth: OrcaProfileAuthStatus,
  cloud: OrcaProfileCloudSummary,
  userDataPath: string
): ActiveOrcaProfileState {
  const profile: OrcaProfileSummary = {
    id: auth.activeProfileId,
    name: cloud.displayName ?? cloud.email,
    avatar: {
      kind: 'initials',
      initials: (cloud.displayName ?? cloud.email).slice(0, 1).toUpperCase() || 'O',
      color: 'neutral'
    },
    kind: 'cloud-linked',
    createdAt: cloud.linkedAt,
    updatedAt: cloud.linkedAt,
    lastOpenedAt: cloud.linkedAt,
    cloud
  }
  return {
    index: {
      schemaVersion: ORCA_PROFILE_INDEX_SCHEMA_VERSION,
      activeProfileId: auth.activeProfileId,
      profiles: [profile]
    },
    profile,
    dataFile: getOrcaProfileDataFile(auth.activeProfileId, userDataPath),
    stateDatabaseFile: getOrcaProfileStateDatabaseFile(auth.activeProfileId, userDataPath),
    profileDirectory: getOrcaProfileDirectory(auth.activeProfileId, userDataPath)
  }
}

export function requireConnectedCloudContext(
  host: SettingsSyncSessionHost,
  options: { allowWhenPolicyBlocked?: boolean } = {}
): ConnectedCloudContext | { readonly ok: false; readonly error: string } {
  if (host.isDisposed() || host.isActionEpochStale?.() || host.isSigningOut?.()) {
    return { ok: false, error: 'Orca account changed while Settings Sync was in progress.' }
  }
  const auth = host.orcaAccount.getAuthStatus()
  if (!auth.configured) {
    return { ok: false, error: 'Orca Cloud is not configured in this build.' }
  }
  if (isManagedAuthBlocked(auth)) {
    return {
      ok: false,
      error: 'Settings Sync is unavailable while organization sign-in requirements are pending.'
    }
  }
  if (auth.state !== 'connected' || !auth.cloud?.userId) {
    return { ok: false, error: 'Sign in to an Orca account to use Settings Sync.' }
  }
  if (
    !options.allowWhenPolicyBlocked &&
    isOrcaCloudTeamFeatureBlocked(auth, ORCA_CLOUD_TEAM_POLICY_FLAGS.settingsSync)
  ) {
    return { ok: false, error: 'Settings Sync is disabled by your organization’s team policy.' }
  }
  const cloudConfigRes = getOrcaCloudAuthConfig(process.env, host.isPackaged)
  if (!cloudConfigRes.configured) {
    return { ok: false, error: cloudConfigRes.setupMessage }
  }
  const active = buildActiveProfileFromAuth(auth, auth.cloud, host.userDataPath)
  const ticket = takeCloudSessionTicket(active.profile.id, host.userDataPath)
  return {
    ok: true,
    userId: auth.cloud.userId,
    active,
    cloudConfig: cloudConfigRes.config,
    ticketGeneration: ticket.generation,
    accountEpoch: host.getAccountEpoch()
  }
}

export function assertSameAccount(
  host: SettingsSyncSessionHost,
  ctx: ConnectedCloudContext,
  options: { allowWhenPolicyBlocked?: boolean } = {}
): void {
  if (
    host.isDisposed() ||
    host.getAccountEpoch() !== ctx.accountEpoch ||
    host.isActionEpochStale?.() ||
    host.isSigningOut?.()
  ) {
    throw new SettingsSyncAbortedError('Orca account changed while Settings Sync was in progress.')
  }
  const auth = host.orcaAccount.getAuthStatus()
  if (isManagedAuthBlocked(auth)) {
    throw new SettingsSyncAbortedError('Organization sign-in policy blocked Settings Sync.')
  }
  if (
    !options.allowWhenPolicyBlocked &&
    isOrcaCloudTeamFeatureBlocked(auth, ORCA_CLOUD_TEAM_POLICY_FLAGS.settingsSync)
  ) {
    throw new SettingsSyncRequestError(403, 'disabled_by_team_policy')
  }
  const ticket = takeCloudSessionTicket(auth.activeProfileId, host.userDataPath)
  if (
    auth.state !== 'connected' ||
    auth.activeProfileId !== ctx.active.profile.id ||
    auth.cloud?.userId !== ctx.userId ||
    ticket.generation !== ctx.ticketGeneration
  ) {
    throw new SettingsSyncAbortedError('Orca account changed while Settings Sync was in progress.')
  }
}

export async function withFencedSession<T>(
  host: SettingsSyncSessionHost,
  ctx: ConnectedCloudContext,
  operation: (session: { accessToken: string }) => Promise<T>,
  options: { allowWhenPolicyBlocked?: boolean } = {}
): Promise<T> {
  const cloudConfigRes = getOrcaCloudAuthConfig(process.env, host.isPackaged)
  if (!cloudConfigRes.configured) {
    throw new Error(cloudConfigRes.setupMessage)
  }
  const result = await runWithFreshOrcaCloudSession(
    cloudConfigRes.config,
    ctx.active,
    host.userDataPath,
    async (session) => {
      assertSameAccount(host, ctx, options)
      return operation(session)
    }
  )
  assertSameAccount(host, ctx, options)
  if (result.status !== 'ok') {
    throw new SettingsSyncRequestError(401, 'reconnect_required')
  }
  return result.value
}
