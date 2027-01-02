import type {
  OrcaCloudCapabilities,
  OrcaCloudOrgSummary,
  OrcaProfileCloudSummary,
  OrcaProfileListState
} from '#shared/orca-profiles/orca-profiles'
import { linkOrcaProfileToCloud } from '../cloud-auth/profile-cloud-index'
import { loadOrCreateProfileIndex } from '../profile-index-store'
import type { OrcaCloudSessionExchangeResponse } from './profile-cloud-session-exchange'
import {
  clearMemoryCloudSession,
  clearOrcaCloudSession,
  flushUnsavedOrcaCloudSessions,
  loadDesktopSession,
  orcaCloudSessionKey,
  readOrcaCloudSession,
  saveOrcaCloudSession,
  type OrcaCloudSession,
  type OrcaCloudSessionReadResult
} from './profile-cloud-session-store'

// All session reads/writes pass through this owner; callers request changes instead of replacing state.

type SessionOwnerState = {
  // Sign-in/out fences older in-flight changes.
  generation: number
  avatar: { generation: number; pendingSignOuts: number }
  // Org changes invalidate old metadata replies, but their rotated tokens must still land.
  linkVersion: number
  issued: number
  committed: number
  // Ignore disk after sign-out even if deletion failed.
  signedOut: boolean
}

export type CloudSessionTicket = { sequence: number; generation: number; linkVersion: number }

export type CloudSessionServerReply = {
  cloud?: OrcaProfileCloudSummary
  organizations?: OrcaCloudOrgSummary[]
  capabilities: OrcaCloudCapabilities
}

const owners = new Map<string, SessionOwnerState>()

function ownerOf(profileId: string, userDataPath: string): SessionOwnerState {
  const key = orcaCloudSessionKey(profileId, userDataPath)
  let owner = owners.get(key)
  if (!owner) {
    owner = {
      generation: 0,
      avatar: { generation: 0, pendingSignOuts: 0 },
      linkVersion: 0,
      issued: 0,
      committed: 0,
      signedOut: false
    }
    owners.set(key, owner)
  }
  return owner
}

function isSameOrgAsLink(
  profileId: string,
  userDataPath: string,
  cloud: OrcaProfileCloudSummary
): boolean {
  const linked = loadOrCreateProfileIndex(userDataPath).profiles.find(
    (profile) => profile.id === profileId
  )?.cloud
  return (linked?.activeOrgId ?? '') === (cloud.activeOrgId ?? '')
}

function relink(
  owner: SessionOwnerState,
  profileId: string,
  userDataPath: string,
  cloud: OrcaProfileCloudSummary | undefined,
  capabilities: OrcaCloudCapabilities
): OrcaProfileListState {
  const orgChanged = cloud && !isSameOrgAsLink(profileId, userDataPath, cloud)
  const list = linkOrcaProfileToCloud(profileId, cloud, userDataPath, capabilities)
  if (orgChanged) {
    owner.linkVersion++
  }
  return list
}

export function loadCloudSessionOnMiss(
  profileId: string,
  userDataPath: string
): Promise<OrcaCloudSessionReadResult | undefined> | undefined {
  return ownerOf(profileId, userDataPath).signedOut
    ? undefined
    : loadDesktopSession(profileId, userDataPath)
}

export function readCloudSession(
  profileId: string,
  userDataPath: string
): OrcaCloudSessionReadResult {
  if (ownerOf(profileId, userDataPath).signedOut) {
    return { status: 'missing', persistence: 'none' }
  }
  return readOrcaCloudSession(profileId, userDataPath)
}

// A token refresh or a failed profile switch does not replace the signed-in account.
export function avatarSessionGeneration(profileId: string, userDataPath: string): number | null {
  const { avatar } = ownerOf(profileId, userDataPath)
  return avatar.pendingSignOuts ? null : avatar.generation
}

export function startAvatarSession(profileId: string, userDataPath: string): void {
  const owner = ownerOf(profileId, userDataPath)
  // Pending sign-outs still reference the previous login.
  owner.avatar = { generation: owner.avatar.generation + 1, pendingSignOuts: 0 }
}

export function suspendAvatarAccess(profileId: string, userDataPath: string): () => void {
  const { avatar } = ownerOf(profileId, userDataPath)
  avatar.generation++
  avatar.pendingSignOuts++
  return () => {
    avatar.pendingSignOuts--
  }
}

/** Take before requests whose replies mutate the session. */
export function takeCloudSessionTicket(
  profileId: string,
  userDataPath: string
): CloudSessionTicket {
  const owner = ownerOf(profileId, userDataPath)
  return { sequence: ++owner.issued, generation: owner.generation, linkVersion: owner.linkVersion }
}

export function sessionFromExchange(exchange: OrcaCloudSessionExchangeResponse): OrcaCloudSession {
  return {
    accessToken: exchange.accessToken,
    refreshToken: exchange.refreshToken,
    expiresAt: exchange.expiresAt,
    organizations: exchange.organizations,
    capabilities: exchange.capabilities,
    identity: { userId: exchange.cloud.userId, cloudProfileId: exchange.cloud.cloudProfileId },
    wakeToken: exchange.wakeToken,
    computerKey: exchange.computerKey
  }
}

/** `requireSealed` refuses memory-only and plaintext saves instead of falling back. */
export function signInCloudSession(
  profileId: string,
  userDataPath: string,
  exchange: OrcaCloudSessionExchangeResponse,
  options: { requireSealed?: boolean } = {}
): ReturnType<typeof saveOrcaCloudSession> {
  const persistence = saveOrcaCloudSession(
    profileId,
    userDataPath,
    sessionFromExchange(exchange),
    options
  )
  invalidateCloudSessionChanges(profileId, userDataPath)
  ownerOf(profileId, userDataPath).signedOut = false
  return persistence
}

/** Puts back the session an unfinished account change replaced; with none, signs out. */
export function restoreCloudSession(
  profileId: string,
  userDataPath: string,
  previous: OrcaCloudSessionReadResult
): void {
  if (previous.status === 'unreadable' && previous.encryptionUnavailable) {
    clearMemoryCloudSession(profileId, userDataPath, previous)
    invalidateCloudSessionChanges(profileId, userDataPath)
    return
  }
  if (previous.status === 'found') {
    try {
      saveOrcaCloudSession(profileId, userDataPath, previous.session)
      invalidateCloudSessionChanges(profileId, userDataPath)
      ownerOf(profileId, userDataPath).signedOut = false
      return
    } catch {
      // The replacement's identity stamp keeps it from being used as the profile's account.
    }
  }
  signOutCloudSession(profileId, userDataPath)
}

export function invalidateCloudSessionChanges(profileId: string, userDataPath: string): void {
  const owner = ownerOf(profileId, userDataPath)
  owner.generation++
  owner.linkVersion++
}

export function signOutCloudSession(profileId: string, userDataPath: string): void {
  invalidateCloudSessionChanges(profileId, userDataPath)
  const owner = ownerOf(profileId, userDataPath)
  owner.avatar.generation++
  owner.signedOut = true
  try {
    clearOrcaCloudSession(profileId, userDataPath)
  } catch {
    // `signedOut` already hides the file, so a revoked token is never read back.
  }
}

// Clear only the token that failed; losing refresh racers must not erase the winner’s session.
export function signOutRevokedCloudSession(
  profileId: string,
  userDataPath: string,
  failed: OrcaCloudSession
): boolean {
  const current = readCloudSession(profileId, userDataPath)
  if (current.status !== 'found' || current.session.refreshToken !== failed.refreshToken) {
    return false
  }
  try {
    // Persist the unexpected sign-out event id and flush any pending agent-CLI lock in one index write.
    linkOrcaProfileToCloud(profileId, undefined, userDataPath, undefined, {
      recordUnexpectedSignout: true
    })
  } catch {
    // Keep the in-memory lock and still clear the revoked token when the index is unwritable.
  }
  signOutCloudSession(profileId, userDataPath)
  return true
}

/** Save rotated tokens unless signed out/replaced: retaining spent tokens can revoke the family.
 * Apply org metadata only if the link has not moved; persist tokens before the best-effort link. */
export function commitCloudSessionRotation(
  profileId: string,
  userDataPath: string,
  ticket: CloudSessionTicket,
  spent: OrcaCloudSession,
  rotated: OrcaCloudSessionExchangeResponse
): OrcaCloudSession | null {
  const owner = ownerOf(profileId, userDataPath)
  const current = readCloudSession(profileId, userDataPath)
  if (
    owner.generation !== ticket.generation ||
    current.status !== 'found' ||
    current.session.refreshToken !== spent.refreshToken
  ) {
    return null
  }
  const tokens = {
    accessToken: rotated.accessToken,
    refreshToken: rotated.refreshToken,
    expiresAt: rotated.expiresAt,
    // Replaced on every rotation: an older token's object may no longer be this sign-in's.
    wakeToken: rotated.wakeToken,
    // Absent while the pairing key is still loading; the service then keeps the one it was told.
    computerKey: rotated.computerKey ?? spent.computerKey
  }
  const linkUnmoved = owner.linkVersion === ticket.linkVersion && ticket.sequence > owner.committed
  const hasPolicyReply = rotated.capabilities !== spent.capabilities
  const capabilities = hasPolicyReply ? rotated.capabilities : current.session.capabilities
  const next = linkUnmoved
    ? {
        ...tokens,
        organizations: rotated.organizations,
        capabilities,
        identity: current.session.identity ?? {
          userId: rotated.cloud.userId,
          cloudProfileId: rotated.cloud.cloudProfileId
        }
      }
    : { ...current.session, ...tokens }
  saveOrcaCloudSession(profileId, userDataPath, next, { spentOnFailure: true })
  if (linkUnmoved) {
    if (hasPolicyReply) {
      owner.committed = ticket.sequence
    }
    try {
      relink(owner, profileId, userDataPath, rotated.cloud, capabilities)
    } catch {
      // The tokens are saved; the link is retried by the next refresh or org change.
    }
  }
  return next
}

// Move the org link before requesting so in-flight refreshes cannot restore the old org.
export function beginCloudSessionRelink(
  profileId: string,
  userDataPath: string
): CloudSessionTicket {
  ownerOf(profileId, userDataPath).linkVersion++
  return takeCloudSessionTicket(profileId, userDataPath)
}

function commitServerReply(
  profileId: string,
  userDataPath: string,
  ticket: CloudSessionTicket,
  reply: CloudSessionServerReply,
  acceptsSameOrg: boolean
): OrcaProfileListState | null {
  const owner = ownerOf(profileId, userDataPath)
  const current = readCloudSession(profileId, userDataPath)
  const linkMoved =
    owner.linkVersion !== ticket.linkVersion &&
    !(acceptsSameOrg && reply.cloud && isSameOrgAsLink(profileId, userDataPath, reply.cloud))
  if (
    owner.generation !== ticket.generation ||
    current.status !== 'found' ||
    linkMoved ||
    ticket.sequence <= owner.committed
  ) {
    return null
  }
  saveOrcaCloudSession(profileId, userDataPath, {
    ...current.session,
    identity:
      current.session.identity ??
      (reply.cloud && { userId: reply.cloud.userId, cloudProfileId: reply.cloud.cloudProfileId }),
    organizations: reply.organizations ?? current.session.organizations,
    capabilities: reply.capabilities
  })
  owner.committed = ticket.sequence
  return relink(owner, profileId, userDataPath, reply.cloud, reply.capabilities)
}

/** Leave tokens untouched; an already-selected org still counts as committed. */
export function commitCloudSessionRelink(
  profileId: string,
  userDataPath: string,
  ticket: CloudSessionTicket,
  reply: CloudSessionServerReply
): OrcaProfileListState | null {
  return commitServerReply(profileId, userDataPath, ticket, reply, true)
}

/** Refuse capability replies if the org link moved after the ticket. */
export function commitCloudSessionCapabilities(
  profileId: string,
  userDataPath: string,
  ticket: CloudSessionTicket,
  reply: CloudSessionServerReply
): OrcaProfileListState | null {
  return commitServerReply(profileId, userDataPath, ticket, reply, false)
}

export function flushUnsavedCloudSessions(): void {
  flushUnsavedOrcaCloudSessions()
}
