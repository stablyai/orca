import type {
  OrcaProfileAuthStatus,
  SelectOrcaProfileOrgResult
} from '../../../shared/orca-profiles/orca-profiles'
import { ensureActiveOrcaProfile } from '../profile-index-store'
import {
  getOrcaCloudAuthConfig,
  isOrcaCloudDevAuthEnabled
} from '../cloud-auth/profile-cloud-auth-config'
import { selectDevOrcaCloudOrg } from '../cloud-auth/profile-cloud-dev-service'
import { getOrcaProfileAuthStatusFromProfile } from '../cloud-auth/profile-cloud-auth-status'
import { selectCloudOrg } from './profile-cloud-org-selection'
import { markOrcaCloudTeamRefreshPending } from '../cloud-session/profile-cloud-team-refresh-pending'
import { forceRefreshOrcaCloudSession } from '../cloud-session/profile-cloud-session-refresh'
import { readCloudSession } from '../cloud-session/profile-cloud-session-owner'
import { bumpOrcaCloudTokenEpoch } from '../cloud-token-epoch'
import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'

/**
 * /auth/org moves the stored selection but not the access token, and auth (sandbox tokens
 * included) reads the team from that token. So the session refreshes at once to speak for the new
 * team, and every sandbox token cached in between is dropped. The switch is saved either way: a
 * refresh that fails here is retried on the next cloud call (and the result says so).
 */
async function refreshForNewTeam(
  config: OrcaCloudAuthConfig,
  userDataPath: string
): Promise<boolean> {
  const active = ensureActiveOrcaProfile(userDataPath)
  try {
    const current = readCloudSession(active.profile.id, userDataPath)
    const refreshed =
      current.status === 'found'
        ? await forceRefreshOrcaCloudSession(config, active, userDataPath, current.session)
        : null
    if (refreshed?.status === 'found') {
      return true
    }
  } catch {
    // A network or server error: retried lazily below.
  } finally {
    bumpOrcaCloudTokenEpoch()
  }
  markOrcaCloudTeamRefreshPending(active.profile.id)
  return false
}

function getCurrentOrcaProfileAuthStatus(userDataPath: string): OrcaProfileAuthStatus {
  return getOrcaProfileAuthStatusFromProfile(ensureActiveOrcaProfile(userDataPath), userDataPath)
}

export async function selectCurrentOrcaProfileOrg(
  userDataPath: string,
  orgId: string | null
): Promise<SelectOrcaProfileOrgResult> {
  const active = ensureActiveOrcaProfile(userDataPath)
  if (isOrcaCloudDevAuthEnabled()) {
    const result = selectDevOrcaCloudOrg(active, userDataPath, orgId)
    if (result.status !== 'updated') {
      return {
        status: 'reconnect-required',
        auth: getOrcaProfileAuthStatusFromProfile(active, userDataPath)
      }
    }
    return {
      status: 'selected',
      auth: getCurrentOrcaProfileAuthStatus(userDataPath),
      activeProfileId: result.list.activeProfileId,
      profiles: result.list.profiles
    }
  }

  const configState = getOrcaCloudAuthConfig()
  if (!configState.configured) {
    return {
      status: 'unconfigured',
      auth: getOrcaProfileAuthStatusFromProfile(active, userDataPath)
    }
  }
  try {
    const list = await selectCloudOrg({
      config: configState.config,
      active,
      userDataPath,
      orgId
    })
    if (!list) {
      return {
        status: 'reconnect-required',
        auth: getOrcaProfileAuthStatusFromProfile(active, userDataPath)
      }
    }
    const refreshed = await refreshForNewTeam(configState.config, userDataPath)
    return {
      status: 'selected',
      auth: getCurrentOrcaProfileAuthStatus(userDataPath),
      activeProfileId: list.activeProfileId,
      profiles: list.profiles,
      ...(refreshed ? {} : { refreshPending: true })
    }
  } catch (error) {
    return {
      status: 'failed',
      auth: getCurrentOrcaProfileAuthStatus(userDataPath),
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
