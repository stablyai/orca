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
import { ORG_SWITCH_REFRESH_FAILED, selectCloudOrg } from './profile-cloud-org-selection'
import { forceRefreshOrcaCloudSession } from '../cloud-session/profile-cloud-session-refresh'
import { readCloudSession } from '../cloud-session/profile-cloud-session-owner'
import { bumpOrcaCloudTokenEpoch } from '../cloud-token-epoch'
import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'

/**
 * /auth/org moves the stored selection but not the access token, and auth (sandbox tokens
 * included) reads the team from that token. So the session refreshes at once to speak for the new
 * team, and every sandbox token cached in between is dropped. A failed refresh fails the switch.
 */
async function refreshForNewTeam(
  config: OrcaCloudAuthConfig,
  userDataPath: string
): Promise<boolean> {
  const active = ensureActiveOrcaProfile(userDataPath)
  const current = readCloudSession(active.profile.id, userDataPath)
  if (current.status !== 'found') {
    return false
  }
  const refreshed = await forceRefreshOrcaCloudSession(
    config,
    active,
    userDataPath,
    current.session
  )
  bumpOrcaCloudTokenEpoch()
  return refreshed.status === 'found'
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
    if (!(await refreshForNewTeam(configState.config, userDataPath))) {
      return {
        status: 'failed',
        auth: getCurrentOrcaProfileAuthStatus(userDataPath),
        error: ORG_SWITCH_REFRESH_FAILED
      }
    }
    return {
      status: 'selected',
      auth: getCurrentOrcaProfileAuthStatus(userDataPath),
      activeProfileId: list.activeProfileId,
      profiles: list.profiles
    }
  } catch (error) {
    return {
      status: 'failed',
      auth: getCurrentOrcaProfileAuthStatus(userDataPath),
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
