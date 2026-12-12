import type { OrcaAccountService } from '../orca-profiles/orca-account-service'
import { getOrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { ensureActiveOrcaProfile } from '../orca-profiles/profile-index-store'
import { runWithFreshOrcaCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-refresh'
import { takeCloudSessionTicket } from '../orca-profiles/cloud-session/profile-cloud-session-owner'
import { isManagedAuthBlocked } from '../../shared/orca-profiles/orca-managed-auth-gate'
import { SettingsSyncRequestError } from './settings-sync-client'
import { SettingsSyncAbortedError } from './settings-sync-status-and-errors'

export type ConnectedCloudContext = {
  readonly ok: true
  readonly userId: string
  readonly active: ReturnType<typeof ensureActiveOrcaProfile>
  readonly cloudConfig: { apiBaseUrl: string }
  readonly ticketGeneration: number
  readonly accountEpoch: number
}

export type SettingsSyncSessionHost = {
  readonly orcaAccount: Pick<OrcaAccountService, 'getAuthStatus'>
  readonly userDataPath: string
  readonly isPackaged?: boolean
  readonly getAccountEpoch: () => number
  readonly isDisposed: () => boolean
}

export function requireConnectedCloudContext(
  host: SettingsSyncSessionHost
): ConnectedCloudContext | { readonly ok: false; readonly error: string } {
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
  const cloudConfigRes = getOrcaCloudAuthConfig(process.env, host.isPackaged)
  if (!cloudConfigRes.configured) {
    return { ok: false, error: cloudConfigRes.setupMessage }
  }
  const active = ensureActiveOrcaProfile(host.userDataPath)
  if (active.profile.cloud?.userId !== auth.cloud.userId) {
    return { ok: false, error: 'Active Orca account changed. Please retry.' }
  }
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

export function assertSameAccount(host: SettingsSyncSessionHost, ctx: ConnectedCloudContext): void {
  if (host.isDisposed() || host.getAccountEpoch() !== ctx.accountEpoch) {
    throw new SettingsSyncAbortedError('Orca account changed while Settings Sync was in progress.')
  }
  const auth = host.orcaAccount.getAuthStatus()
  if (isManagedAuthBlocked(auth)) {
    throw new SettingsSyncAbortedError('Organization sign-in policy blocked Settings Sync.')
  }
  const current = ensureActiveOrcaProfile(host.userDataPath)
  const ticket = takeCloudSessionTicket(current.profile.id, host.userDataPath)
  if (
    current.profile.id !== ctx.active.profile.id ||
    current.profile.cloud?.userId !== ctx.userId ||
    ticket.generation !== ctx.ticketGeneration
  ) {
    throw new SettingsSyncAbortedError('Orca account changed while Settings Sync was in progress.')
  }
}

export async function withFencedSession<T>(
  host: SettingsSyncSessionHost,
  ctx: ConnectedCloudContext,
  operation: (session: { accessToken: string }) => Promise<T>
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
      assertSameAccount(host, ctx)
      return operation(session)
    }
  )
  assertSameAccount(host, ctx)
  if (result.status !== 'ok') {
    throw new SettingsSyncRequestError(401, 'reconnect_required')
  }
  return result.value
}
