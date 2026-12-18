import type {
  ConnectCurrentTopoProfileResult,
  CreateCloudLinkedTopoProfileArgs,
  CreateCloudLinkedTopoProfileResult,
  TopoProfileAuthStatus,
  SelectTopoProfileOrgResult,
  SignOutCurrentTopoProfileResult
} from '../../../shared/topo-profiles/topo-profiles'
import { ensureActiveTopoProfile } from '../profile-index-store'
import { getTopoCloudAuthConfig, isTopoCloudDevAuthEnabled } from './profile-cloud-auth-config'
import {
  invalidateCloudSessionChanges,
  readCloudSession,
  signInCloudSession,
  signOutCloudSession
} from '../cloud-session/profile-cloud-session-owner'
import {
  createTopoCloudProfile,
  exchangeTopoCloudAuthCode,
  revokeTopoCloudSession
} from './profile-cloud-client'
import { cloudSignInFailure } from './profile-cloud-request-error'
import { beginTopoCloudPkceFlow, type TopoCloudBrowserReturn } from './profile-cloud-pkce'
import { topoCloudCallbackOutcomeOf } from './profile-cloud-callback-page'
import {
  createCloudLinkedTopoProfileRecord,
  unlinkTopoProfileFromCloud
} from './profile-cloud-index'
import { runWithFreshTopoCloudSession } from '../cloud-session/profile-cloud-session-refresh'
import {
  connectDevTopoCloudProfile,
  createDevCloudLinkedTopoProfile,
  selectDevTopoCloudOrg
} from './profile-cloud-dev-service'
import { getTopoProfileAuthStatusFromProfile } from './profile-cloud-auth-status'
import { selectCloudOrg } from '../cloud-org/profile-cloud-org-selection'
import {
  endTopoCloudSignInProgress,
  setTopoCloudSignInLink,
  startTopoCloudSignInProgress
} from './profile-cloud-sign-in-progress'
import { clearRelayRegionPreferenceCache } from '../../runtime/mobile-cloud-relay/region-selection/relay-region-preference'

import './profile-cloud-capability-refresh'
import {
  commitExchangedCloudSession,
  type CloudSessionCommitGuards
} from '../cloud-session/profile-cloud-session-commit'
import * as connectAttempts from './profile-cloud-connect-attempts'
import { loadOrCreateHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'

function invalidateOutstandingCloudConnectAttempts(): number {
  const epoch = connectAttempts.supersedeCloudConnectAttempts()
  endTopoCloudSignInProgress()
  return epoch
}

export function getCurrentTopoProfileAuthStatus(userDataPath: string): TopoProfileAuthStatus {
  return getTopoProfileAuthStatusFromProfile(ensureActiveTopoProfile(userDataPath), userDataPath)
}

export async function connectCurrentTopoProfile(
  userDataPath: string,
  openBrowser: (url: string) => Promise<void>,
  mayCommit?: CloudSessionCommitGuards['mayCommit']
): Promise<ConnectCurrentTopoProfileResult> {
  const active = ensureActiveTopoProfile(userDataPath)
  if (isTopoCloudDevAuthEnabled()) {
    const list = connectDevTopoCloudProfile(active, userDataPath)
    return {
      status: 'connected',
      auth: getCurrentTopoProfileAuthStatus(userDataPath),
      activeProfileId: list.activeProfileId,
      profiles: list.profiles
    }
  }

  const configState = getTopoCloudAuthConfig()
  if (!configState.configured) {
    return {
      status: 'unconfigured',
      auth: getTopoProfileAuthStatusFromProfile(active, userDataPath)
    }
  }

  const attempt = connectAttempts.beginCloudConnectAttempt()
  const browserWait = new AbortController()
  startTopoCloudSignInProgress(attempt, () => browserWait.abort())
  let respondToBrowser: TopoCloudBrowserReturn['respond'] | undefined
  const finish = (result: ConnectCurrentTopoProfileResult): ConnectCurrentTopoProfileResult => {
    respondToBrowser?.(topoCloudCallbackOutcomeOf(result))
    return result
  }
  try {
    const code = await beginTopoCloudPkceFlow(configState.config, active.profile.id, {
      openBrowser,
      signal: browserWait.signal,
      onAuthorizeUrl: (link) => setTopoCloudSignInLink(attempt, link)
    })
    respondToBrowser = code.respond
    // The browser came back, so its link is spent.
    setTopoCloudSignInLink(attempt, null)
    if (connectAttempts.isCloudConnectAttemptSuperseded(attempt)) {
      return finish({ status: 'cancelled', auth: getCurrentTopoProfileAuthStatus(userDataPath) })
    }
    const exchange = await exchangeTopoCloudAuthCode(configState.config, {
      ...code,
      localProfileId: active.profile.id,
      // Created if missing: a first sign-in may come before anything else wrote it.
      machineId: await loadOrCreateHostInstallationId(userDataPath).catch(() => null)
    })
    const outcome = await commitExchangedCloudSession({
      config: configState.config,
      profileId: active.profile.id,
      userDataPath,
      attempt,
      exchange,
      guards: { mayCommit }
    })
    if (outcome.status === 'cancelled') {
      return finish({ status: 'cancelled', auth: getCurrentTopoProfileAuthStatus(userDataPath) })
    }
    if (outcome.status === 'refused') {
      // The refusal's English, and its code when it has one.
      return finish({
        ...outcome,
        status: 'failed',
        auth: getCurrentTopoProfileAuthStatus(userDataPath)
      })
    }
    return finish({
      status: 'connected',
      auth: getCurrentTopoProfileAuthStatus(userDataPath),
      activeProfileId: outcome.list.activeProfileId,
      profiles: outcome.list.profiles
    })
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    if (
      message === 'topo_cloud_auth_timeout' &&
      connectAttempts.isNewestCloudConnectAttempt(attempt)
    ) {
      return finish({ status: 'timed-out', auth: getCurrentTopoProfileAuthStatus(userDataPath) })
    }
    if (
      message === 'topo_cloud_auth_timeout' ||
      message === 'topo_cloud_auth_denied' ||
      message === 'topo_cloud_auth_cancelled'
    ) {
      return finish({ status: 'cancelled', auth: getCurrentTopoProfileAuthStatus(userDataPath) })
    }
    return finish({
      status: 'failed',
      auth: getCurrentTopoProfileAuthStatus(userDataPath),
      ...cloudSignInFailure(error, message)
    })
  } finally {
    endTopoCloudSignInProgress(attempt)
  }
}

export async function signOutCurrentTopoProfile(
  userDataPath: string
): Promise<SignOutCurrentTopoProfileResult> {
  // Pending browser sign-ins must not relink after explicit sign-out.
  const signOutEpoch = invalidateOutstandingCloudConnectAttempts()
  const active = ensureActiveTopoProfile(userDataPath)
  const configState = getTopoCloudAuthConfig()
  const session = readCloudSession(active.profile.id, userDataPath)
  // Fence before network I/O so in-flight refreshes cannot save after sign-out.
  invalidateCloudSessionChanges(active.profile.id, userDataPath)
  if (!isTopoCloudDevAuthEnabled() && configState.configured && session.status === 'found') {
    await revokeTopoCloudSession(configState.config, session.session).catch(() => undefined)
  }
  if (connectAttempts.cloudConnectLinkEpoch() > signOutEpoch) {
    const current = ensureActiveTopoProfile(userDataPath)
    return {
      status: 'signed-out',
      auth: getCurrentTopoProfileAuthStatus(userDataPath),
      activeProfileId: current.index.activeProfileId,
      profiles: current.index.profiles
    }
  }
  signOutCloudSession(active.profile.id, userDataPath)
  const list = unlinkTopoProfileFromCloud(active.profile.id, userDataPath)
  try {
    clearRelayRegionPreferenceCache(userDataPath)
  } catch {
    // A leftover latency cache must not fail the sign-out itself.
  }
  return {
    status: 'signed-out',
    auth: getCurrentTopoProfileAuthStatus(userDataPath),
    activeProfileId: list.activeProfileId,
    profiles: list.profiles
  }
}

export async function createCloudLinkedTopoProfile(
  userDataPath: string,
  args: CreateCloudLinkedTopoProfileArgs
): Promise<CreateCloudLinkedTopoProfileResult> {
  const active = ensureActiveTopoProfile(userDataPath)
  const currentAuth = () => getCurrentTopoProfileAuthStatus(userDataPath)
  if (isTopoCloudDevAuthEnabled()) {
    const result = createDevCloudLinkedTopoProfile(active, userDataPath, args)
    if (result.status !== 'created') {
      return {
        status: 'reconnect-required',
        auth: getTopoProfileAuthStatusFromProfile(active, userDataPath)
      }
    }
    return {
      status: 'created',
      auth: currentAuth(),
      activeProfileId: result.list.activeProfileId,
      profiles: result.list.profiles,
      profile: result.list.profile
    }
  }

  const configState = getTopoCloudAuthConfig()
  if (!configState.configured) {
    return {
      status: 'unconfigured',
      auth: getTopoProfileAuthStatusFromProfile(active, userDataPath)
    }
  }
  try {
    const operation = await runWithFreshTopoCloudSession(
      configState.config,
      active,
      userDataPath,
      (session) => createTopoCloudProfile(configState.config, session, args)
    )
    if (operation.status !== 'ok') {
      return { status: 'reconnect-required', auth: currentAuth() }
    }
    const created = operation.value
    const list = createCloudLinkedTopoProfileRecord(
      created.cloud,
      { name: args.name, capabilities: created.capabilities },
      userDataPath
    )
    signInCloudSession(list.profile.id, userDataPath, created)
    return {
      status: 'created',
      auth: currentAuth(),
      activeProfileId: list.activeProfileId,
      profiles: list.profiles,
      profile: list.profile
    }
  } catch (error) {
    return {
      status: 'failed',
      auth: currentAuth(),
      error: error instanceof Error ? error.message : String(error)
    }
  }
}

export async function selectCurrentTopoProfileOrg(
  userDataPath: string,
  orgId: string
): Promise<SelectTopoProfileOrgResult> {
  const active = ensureActiveTopoProfile(userDataPath)
  const currentAuth = () => getCurrentTopoProfileAuthStatus(userDataPath)
  if (isTopoCloudDevAuthEnabled()) {
    const result = selectDevTopoCloudOrg(active, userDataPath, orgId)
    if (result.status !== 'updated') {
      return {
        status: 'reconnect-required',
        auth: getTopoProfileAuthStatusFromProfile(active, userDataPath)
      }
    }
    return {
      status: 'selected',
      auth: currentAuth(),
      activeProfileId: result.list.activeProfileId,
      profiles: result.list.profiles
    }
  }

  const configState = getTopoCloudAuthConfig()
  if (!configState.configured) {
    return {
      status: 'unconfigured',
      auth: getTopoProfileAuthStatusFromProfile(active, userDataPath)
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
      return { status: 'reconnect-required', auth: currentAuth() }
    }
    return {
      status: 'selected',
      auth: currentAuth(),
      activeProfileId: list.activeProfileId,
      profiles: list.profiles
    }
  } catch (error) {
    return {
      status: 'failed',
      auth: currentAuth(),
      error: error instanceof Error ? error.message : String(error)
    }
  }
}
