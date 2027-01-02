import { setAgentFullAccessPolicy } from '#shared/agent-launch/permissions/agent-full-access-policy'
import { agentCliPolicy, type AgentCliPolicy } from '#shared/updater/agent-cli-update-mode'
import type { OrcaCloudCapabilities } from '#shared/orca-profiles/orca-cloud-capabilities'
import {
  managesUpdates,
  ORCA_CLOUD_TEAM_POLICY_FLAGS,
  getGoverningTeamCapabilities,
  type OrcaCloudTeamFeatureFlag
} from '#shared/orca-profiles/orca-cloud-team-policy'
import type { OrcaManagedAuthGateState } from '#shared/orca-profiles/orca-managed-policy'
import { evaluateManagedAuthGate } from '#shared/orca-profiles/orca-managed-auth-gate'
import type { OrcaProfileSummary } from '#shared/orca-profiles/orca-profiles'
import type { OrcaCloudSession } from '../cloud-session/profile-cloud-session-store'
import { sessionBelongsToProfile } from '../cloud-session/profile-cloud-session-identity'
import { getManagedPolicyState } from '../managed-policy/managed-policy-state'

type ActiveTeamProfile = {
  root: string
  profile: OrcaProfileSummary
  session:
    | Pick<OrcaCloudSession, 'identity' | 'capabilities' | 'organizations' | 'computerKey'>
    | undefined
  known: boolean
  sessionUnreadable?: boolean
  sessionRevision: number
  botsInside?: { userId?: string; orgIds?: readonly string[] }
}

let active: ActiveTeamProfile | undefined
let queued = false
const listeners = new Set<() => void>()

function getActiveCloudSession(): ActiveTeamProfile['session'] {
  const cloud = active?.profile.cloud
  const session = active?.session
  return cloud && session && sessionBelongsToProfile(session, cloud) ? session : undefined
}

export function isActiveTeamSessionUnreadable(): boolean {
  return !!active?.profile.cloud && active.sessionUnreadable === true
}

export function areActiveTeamCapabilitiesKnown(): boolean {
  return active?.known === true && !isActiveTeamSessionUnreadable()
}

export function getActiveTeamProfile(): OrcaProfileSummary | undefined {
  return active?.profile
}

export function getActiveTeamRules(): Pick<ActiveTeamProfile, 'profile' | 'session'> | undefined {
  if (active && areActiveTeamCapabilitiesKnown()) {
    return { profile: active.profile, session: getActiveCloudSession() }
  }
  return undefined
}

/** The active profile's authenticated account, fenced by the session owner's clear. */
export function getActiveOrcaSessionAccount(): string | null {
  return getActiveCloudSession() ? (active?.profile.cloud?.userId ?? null) : null
}

/** The active profile's signed-in account, current on every index write; its session may still load. */
export function getActiveOrcaProfileAccount(): string | null {
  return active?.profile.cloud?.userId ?? null
}

/** Signed in, and the sign-in service was not told `key` for this computer. */
export function isComputerKeyUntold(key: string | undefined): boolean {
  const session = getActiveCloudSession()
  return session !== undefined && session.computerKey !== key
}

export function getActiveTeamCapabilities(): OrcaCloudCapabilities | undefined {
  return getGoverningTeamCapabilities(getActiveCloudSession()?.capabilities)
}

/** A flag of the signed-in account's own session (not only a governing team's). */
export function isActiveCloudFlagOn(flag: string): boolean {
  const flags = getActiveCloudSession()?.capabilities?.flags
  return flags !== undefined && flags !== null && Object.hasOwn(flags, flag) && flags[flag] === true
}

/** True only while the signed-in account's own session sends the flag as false. */
export function isActiveCloudFlagOff(flag: string): boolean {
  const flags = getActiveCloudSession()?.capabilities?.flags
  return (
    flags !== undefined && flags !== null && Object.hasOwn(flags, flag) && flags[flag] === false
  )
}

export function getActivePolicyRefreshState(): 'governed' | 'member' | 'personal' | undefined {
  const session = getActiveCloudSession()
  if (!session) {
    return undefined
  }
  if (getGoverningTeamCapabilities(session.capabilities)) {
    return 'governed'
  }
  return session.organizations?.length || active?.profile.cloud?.activeOrgId ? 'member' : 'personal'
}

export function getActiveTeamProfileScope():
  | { profileId: string; userId: string; cloudProfileId: string; root: string }
  | undefined {
  const profile = active?.profile
  if (active && profile?.cloud && getActiveTeamCapabilities()) {
    return {
      profileId: profile.id,
      userId: profile.cloud.userId,
      cloudProfileId: profile.cloud.cloudProfileId,
      root: active.root
    }
  }
  return undefined
}

export function getActiveAgentCliPolicy(): AgentCliPolicy {
  const cloud = active?.profile.cloud
  const session = getActiveCloudSession()
  if (
    cloud &&
    session &&
    getActivePolicyRefreshState() === 'governed' &&
    session.identity?.cloudProfileId !== cloud.cloudProfileId
  ) {
    return 'pending'
  }
  const policy = agentCliPolicy({
    cloud,
    state: session ? 'connected' : 'reconnect-required',
    capabilities: session?.capabilities
  })
  return policy === 'auto' && managesUpdates(getActiveTeamCapabilities()?.teamPolicy)
    ? 'pending'
    : policy
}

let fence = { cloudIdentity: '', policyGeneration: 0 }
export function captureAgentCliPolicy() {
  return fence
}

function authorization() {
  return [
    getActivePolicyRefreshState(),
    getActiveAgentCliPolicy(),
    managesUpdates(getActiveTeamCapabilities()?.teamPolicy),
    isActiveManagedAuthBlocked()
  ].join(':')
}

let publishedAuthorization = ''
export function checkTeamPolicyExpiry(): void {
  if (publishedAuthorization !== authorization()) {
    publishChange(publishedAuthorization)
  }
}

function publishChange(previous: string, reset = false) {
  if (active && !active.known && (!active.profile.cloud || getActiveCloudSession())) {
    active.known = true
  }
  const next = authorization()
  const cloud = active?.profile.cloud
  const cloudIdentity = JSON.stringify([
    active?.root,
    active?.profile.id,
    cloud?.userId,
    cloud?.cloudProfileId
  ])
  if (
    reset ||
    cloudIdentity !== fence.cloudIdentity ||
    previous !== next ||
    publishedAuthorization !== next
  ) {
    fence = { cloudIdentity, policyGeneration: fence.policyGeneration + 1 }
  }
  publishedAuthorization = next
  notify()
}

export function initializeActiveTeamProfile(
  root: string,
  profile: OrcaProfileSummary
): (session: OrcaCloudSession | undefined, unreadable?: boolean) => void {
  // Read at each use, so a rule that arrives or expires applies to the next launch and approval.
  setAgentFullAccessPolicy(() => isTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.agentFullAccess))
  const candidate: ActiveTeamProfile = {
    root,
    profile,
    session: undefined,
    known: !profile.cloud,
    sessionRevision: 0
  }
  active = candidate
  publishChange('', true)
  return (session, unreadable = false) => {
    if (active === candidate && candidate.sessionRevision === 0) {
      observeActiveTeamSession(root, profile.id, session, unreadable)
    }
  }
}

export function observeActiveTeamProfile(root: string, profile: OrcaProfileSummary): void {
  if (active?.root !== root) {
    return
  }
  const previous = authorization()
  if (active.profile.id !== profile.id) {
    active = { root, profile, session: undefined, known: !profile.cloud, sessionRevision: 0 }
  } else {
    active.profile = profile
    if (!profile.cloud) {
      active.sessionUnreadable = false
    }
  }
  publishChange(previous)
}

export function observeActiveTeamSession(
  root: string,
  profileId: string,
  session: OrcaCloudSession | ActiveTeamProfile['session'],
  unreadable = false
): void {
  if (active?.root !== root || active.profile.id !== profileId) {
    return
  }
  const previous = authorization()
  active.session = session
    ? {
        identity: session.identity,
        capabilities: session.capabilities,
        organizations: session.organizations,
        computerKey: session.computerKey
      }
    : undefined
  // An answer without usable rules keeps the last known one of the same account.
  const policy = getGoverningTeamCapabilities(session?.capabilities)?.teamPolicy
  if (policy || session?.capabilities?.refreshedAtSource !== 'fallback') {
    const userId = session?.identity?.userId
    active.botsInside = { userId, orgIds: policy?.botSharingInsideOrgIds }
  }
  active.sessionUnreadable = !session && unreadable
  active.sessionRevision++
  publishChange(previous, !session)
}

function notify(): void {
  if (queued || listeners.size === 0) {
    return
  }
  queued = true
  queueMicrotask(() => {
    queued = false
    for (const listener of listeners) {
      listener()
    }
  })
}

export function onTeamCapabilitiesInvalidated(listener: () => void): () => void {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

export function getActiveManagedAuthGate(now = Date.now()): OrcaManagedAuthGateState | undefined {
  const loadState = getManagedPolicyState()
  if (loadState.status === 'none') {
    return undefined
  }
  const session = getActiveCloudSession()
  const cloud = active?.profile.cloud
  return evaluateManagedAuthGate(
    loadState,
    {
      state: cloud && session ? 'connected' : cloud ? 'reconnect-required' : 'local',
      cloud,
      organizations: session?.organizations,
      capabilities: session?.capabilities
    },
    now
  )
}

export function isActiveManagedAuthBlocked(now = Date.now()): boolean {
  return getActiveManagedAuthGate(now)?.blocked === true
}

/** Epoch ms when the active managed session's offline grace window expires, if currently unblocked. */
export function getActiveManagedOfflineGraceExpiryAt(now = Date.now()): number | undefined {
  const gate = getActiveManagedAuthGate(now)
  if (!gate || gate.blocked) {
    return undefined
  }
  const refreshedAt = getActiveCloudSession()?.capabilities?.refreshedAt
  if (typeof refreshedAt !== 'number' || !Number.isFinite(refreshedAt)) {
    return undefined
  }
  return refreshedAt + gate.offlineGraceHours * 60 * 60 * 1000
}

export function isTeamFeatureBlocked(flag: OrcaCloudTeamFeatureFlag): boolean {
  if (isActiveManagedAuthBlocked()) {
    return true
  }
  return getActiveTeamCapabilities()?.flags[flag] === false
}

/** The account's teams that only share bots with their members, as last known. */
export function teamsSharingBotsInside(): readonly string[] {
  const session = getActiveCloudSession()
  const known = active?.botsInside
  return (session && known?.userId === session.identity?.userId && known?.orgIds) || []
}

export function onTeamFeatureBlockChanged(
  flag: OrcaCloudTeamFeatureFlag,
  listener: (blocked: boolean) => void
): () => void {
  let blocked = isTeamFeatureBlocked(flag)
  return onTeamCapabilitiesInvalidated(() => {
    const next = isTeamFeatureBlocked(flag)
    if (next !== blocked) {
      blocked = next
      listener(blocked)
    }
  })
}
