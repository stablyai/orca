// What this computer's account may do with Orca Cloud Bots, from auth's per-team flags (DESIGN 9):
// `cloud.bots` creates and enables bots, `cloud.bots.read` alone keeps existing ones readable.
import type { CloudBotsStatus } from '../../shared/cloud-bots-ipc/cloud-bots-ipc-contract'
import type { OrcaCloudAuthConfig } from '../orca-profiles/cloud-auth/profile-cloud-auth-config'
import { readFreshOrcaCloudSession } from '../orca-profiles/cloud-session/profile-cloud-session-refresh'
import { ensureActiveOrcaProfile } from '../orca-profiles/profile-index-store'

export const CLOUD_BOTS_CAPABILITY = 'cloud.bots'
export const CLOUD_BOTS_READ_CAPABILITY = 'cloud.bots.read'

export async function readCloudBotsStatus(
  authConfig: OrcaCloudAuthConfig | null,
  userDataPath: string
): Promise<CloudBotsStatus> {
  const active = ensureActiveOrcaProfile(userDataPath)
  const cloud = active.profile.cloud
  if (!cloud) {
    return { state: 'signed_out' }
  }
  // Cloud bots belong to a team; a personal account and a build without sign-in have none.
  if (!authConfig || !cloud.activeOrgId) {
    return { state: 'off' }
  }
  const session = await readFreshOrcaCloudSession(authConfig, active, userDataPath).catch(
    () => null
  )
  // A refresh that failed (offline) is not a sign-out.
  if (session === null) {
    return { state: 'unreachable' }
  }
  if (session.status !== 'found') {
    return { state: 'signed_out' }
  }
  const { flags } = session.session.capabilities
  const scope = { userId: cloud.userId, orgId: cloud.activeOrgId }
  if (flags[CLOUD_BOTS_CAPABILITY] === true) {
    return { state: 'create', ...scope }
  }
  return flags[CLOUD_BOTS_READ_CAPABILITY] === true ? { state: 'read', ...scope } : { state: 'off' }
}
