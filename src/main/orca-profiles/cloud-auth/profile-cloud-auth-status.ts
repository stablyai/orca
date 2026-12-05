import type { OrcaProfileAuthStatus } from '../../../shared/orca-profiles/orca-profiles'
import { evaluateManagedAuthGate } from '../../../shared/orca-profiles/orca-managed-auth-gate'
import type { ActiveOrcaProfileState } from '../profile-index-store'
import { getManagedPolicyState } from '../managed-policy/managed-policy-state'
import { getOrcaCloudAuthConfig, isOrcaCloudDevAuthEnabled } from './profile-cloud-auth-config'
import { readCloudSession } from '../cloud-session/profile-cloud-session-owner'
import { sessionBelongsToProfile } from '../cloud-session/profile-cloud-session-identity'

function withManagedGate(status: OrcaProfileAuthStatus): OrcaProfileAuthStatus {
  const config = getOrcaCloudAuthConfig()
  const withProvider =
    config.configured && config.config.provider
      ? { ...status, provider: config.config.provider }
      : status
  const managedGate = evaluateManagedAuthGate(getManagedPolicyState(), withProvider)
  return managedGate ? { ...withProvider, managedGate } : withProvider
}

export function getOrcaProfileAuthStatusFromProfile(
  active: ActiveOrcaProfileState,
  userDataPath: string
): OrcaProfileAuthStatus {
  const configState = getOrcaCloudAuthConfig()
  const devAuthEnabled = isOrcaCloudDevAuthEnabled()
  const configured = configState.configured || devAuthEnabled
  const cloud = active.profile.cloud
  if (!cloud) {
    return withManagedGate({
      activeProfileId: active.profile.id,
      configured,
      state: configured ? 'local' : 'unconfigured',
      persistence: 'none',
      setupMessage: configured ? undefined : configState.setupMessage
    })
  }

  const session = readCloudSession(active.profile.id, userDataPath)
  if (!configured) {
    return withManagedGate({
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
    })
  }
  if (
    session.status === 'found' &&
    configState.configured &&
    session.session.provider !== configState.config.provider
  ) {
    return withManagedGate({
      activeProfileId: active.profile.id,
      configured: true,
      state: 'reconnect-required',
      persistence: 'none',
      cloud,
      credentialError: 'This saved sign-in belongs to another account backend. Sign in again.'
    })
  }
  if (session.status === 'found' && !sessionBelongsToProfile(session.session, cloud)) {
    return withManagedGate({
      activeProfileId: active.profile.id,
      configured,
      state: 'reconnect-required',
      persistence: 'none',
      cloud,
      credentialError: 'The saved sign-in belongs to a different Orca account. Sign in again.'
    })
  }
  if (session.status === 'found') {
    return withManagedGate({
      activeProfileId: active.profile.id,
      configured,
      state: 'connected',
      persistence: session.persistence,
      cloud,
      organizations: session.session.organizations,
      capabilities: session.session.capabilities
    })
  }

  return withManagedGate({
    activeProfileId: active.profile.id,
    configured,
    state: 'reconnect-required',
    persistence: 'none',
    cloud,
    credentialError:
      session.status === 'decrypt-failed' || session.status === 'unreadable'
        ? session.error
        : undefined
  })
}
