import type { OrcaProfileAuthStatus } from '../../../shared/orca-profiles/orca-profiles'
import type { ActiveOrcaProfileState } from '../profile-index-store'
import {
  getOrcaCloudAuthConfig,
  isOrcaCloudDevAuthEnabled,
  isPackagedOrcaBuild
} from './profile-cloud-auth-config'
import { forcedOrcaCloudAvailability } from './orca-cloud-forced'
import { readCloudSession } from '../cloud-session/profile-cloud-session-owner'
import { getReconnectReason } from '../cloud-session/profile-cloud-reconnect-reason'
import { sessionBelongsToProfile } from '../cloud-session/profile-cloud-session-identity'

export function getOrcaProfileAuthStatusFromProfile(
  active: ActiveOrcaProfileState,
  userDataPath: string
): OrcaProfileAuthStatus {
  const status = readAuthStatus(active, userDataPath)
  const forced = forcedOrcaCloudAvailability(process.env, isPackagedOrcaBuild())
  return forced === null ? status : { ...status, orcaCloudForced: forced }
}

function readAuthStatus(
  active: ActiveOrcaProfileState,
  userDataPath: string
): OrcaProfileAuthStatus {
  const configState = getOrcaCloudAuthConfig()
  const devAuthEnabled = isOrcaCloudDevAuthEnabled()
  const configured = configState.configured || devAuthEnabled
  const cloud = active.profile.cloud
  if (!cloud) {
    return {
      activeProfileId: active.profile.id,
      configured,
      state: configured ? 'local' : 'unconfigured',
      persistence: 'none',
      setupMessage: configured ? undefined : configState.setupMessage
    }
  }

  const session = readCloudSession(active.profile.id, userDataPath)
  if (!configured) {
    return {
      activeProfileId: active.profile.id,
      configured: false,
      state: 'unconfigured',
      persistence: session.status === 'found' ? session.persistence : 'none',
      cloud,
      credentialError:
        session.status === 'decrypt-failed' || session.status === 'unreadable'
          ? session.error
          : undefined,
      setupMessage: configState.setupMessage
    }
  }
  if (session.status === 'found' && !sessionBelongsToProfile(session.session, cloud)) {
    return {
      activeProfileId: active.profile.id,
      configured,
      state: 'reconnect-required',
      persistence: 'none',
      cloud,
      credentialError: 'The saved sign-in belongs to a different Orca account. Sign in again.'
    }
  }
  if (session.status === 'found') {
    return {
      activeProfileId: active.profile.id,
      configured,
      state: 'connected',
      persistence: session.persistence,
      cloud,
      organizations: session.session.organizations,
      capabilities: session.session.capabilities
    }
  }

  const reconnectReason = getReconnectReason(active.profile.id)
  return {
    activeProfileId: active.profile.id,
    configured,
    state: 'reconnect-required',
    persistence: 'none',
    cloud,
    ...(reconnectReason ? { reconnectReason } : {}),
    credentialError:
      session.status === 'decrypt-failed' || session.status === 'unreadable'
        ? session.error
        : undefined
  }
}
