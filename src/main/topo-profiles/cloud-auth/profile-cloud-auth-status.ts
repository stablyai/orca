import type { MobileRelayAuthStatus } from '../../../shared/mobile-relay-availability'
import type { TopoProfileAuthStatus } from '../../../shared/topo-profiles/topo-profiles'
import { englishTranslate } from '../../../shared/i18n/english-translate'
import { getRuntimeDesktopSurface } from '../../runtime/construction/runtime-desktop-surface'
import { evaluateManagedAuthGate } from '../../../shared/topo-profiles/topo-managed-auth-gate'
import type { ActiveTopoProfileState } from '../profile-index-store'
import { getManagedPolicyState } from '../managed-policy/managed-policy-state'
import { getTopoCloudAuthConfig, isTopoCloudDevAuthEnabled } from './profile-cloud-auth-config'
import { readCloudSession } from '../cloud-session/profile-cloud-session-owner'
import { sessionBelongsToProfile } from '../cloud-session/profile-cloud-session-identity'

function withManagedGate(
  status: TopoProfileAuthStatus,
  signInOrigin?: string
): TopoProfileAuthStatus {
  const withOrigin = signInOrigin ? { ...status, signInOrigin } : status
  const managedGate = evaluateManagedAuthGate(getManagedPolicyState(), withOrigin)
  return managedGate ? { ...withOrigin, managedGate } : withOrigin
}

export function getTopoProfileAuthStatusFromProfile(
  active: ActiveTopoProfileState,
  userDataPath: string
): MobileRelayAuthStatus {
  const configState = getTopoCloudAuthConfig()
  const status = cloudAuthStatus(active, userDataPath, configState)
  return configState.configured && configState.config.relayAuthMode !== 'cloud-session'
    ? { ...status, relaySelfHosted: true }
    : status
}

function cloudAuthStatus(
  active: ActiveTopoProfileState,
  userDataPath: string,
  configState: ReturnType<typeof getTopoCloudAuthConfig>
): TopoProfileAuthStatus {
  const signInOrigin = configState.configured
    ? new URL(configState.config.authorizeEndpoint).origin
    : undefined
  const devAuthEnabled = isTopoCloudDevAuthEnabled()
  const configured = configState.configured || devAuthEnabled
  const cloud = active.profile.cloud
  if (!cloud) {
    return withManagedGate(
      {
        activeProfileId: active.profile.id,
        configured,
        state: configured ? 'local' : 'unconfigured',
        persistence: 'none',
        setupMessage: configured ? undefined : configState.setupMessage
      },
      signInOrigin
    )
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
  if (session.status === 'found' && !sessionBelongsToProfile(session.session, cloud)) {
    const translate = getRuntimeDesktopSurface().translateNotification ?? englishTranslate
    return withManagedGate(
      {
        activeProfileId: active.profile.id,
        configured,
        state: 'reconnect-required',
        persistence: 'none',
        cloud,
        credentialError: translate(
          'topoProfiles.auth.errors.differentAccount',
          'The saved sign-in belongs to a different Topo account. Sign in again.'
        )
      },
      signInOrigin
    )
  }
  if (session.status === 'found') {
    return withManagedGate(
      {
        activeProfileId: active.profile.id,
        configured,
        state: 'connected',
        persistence: session.persistence,
        cloud,
        organizations: session.session.organizations,
        capabilities:
          session.session.identity?.cloudProfileId === cloud.cloudProfileId
            ? session.session.capabilities
            : { ...session.session.capabilities, refreshedAtSource: 'fallback' }
      },
      signInOrigin
    )
  }

  return withManagedGate(
    {
      activeProfileId: active.profile.id,
      configured,
      state: 'reconnect-required',
      persistence: 'none',
      cloud,
      credentialError:
        session.status === 'decrypt-failed' || session.status === 'unreadable'
          ? session.error
          : undefined
    },
    signInOrigin
  )
}
