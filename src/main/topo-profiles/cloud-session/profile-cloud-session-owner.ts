import type {
  TopoCloudCapabilities,
  TopoCloudOrgSummary,
  TopoProfileCloudSummary,
  TopoProfileListState
} from '../../../shared/topo-profiles/topo-profiles'
import { linkTopoProfileToCloud } from '../cloud-auth/profile-cloud-index'
import { loadOrCreateProfileIndex } from '../profile-index-store'
import type { TopoCloudSessionExchangeResponse } from './profile-cloud-session-exchange'
import {
  clearTopoCloudSession,
  flushUnsavedTopoCloudSessions,
  topoCloudSessionKey,
  readTopoCloudSession,
  saveTopoCloudSession,
  type TopoCloudSession,
  type TopoCloudSessionReadResult
} from './profile-cloud-session-store'

// All session reads/writes pass through this owner; callers request changes instead of replacing state.

type SessionOwnerState = {
  // Sign-in/out fences older in-flight changes.
  generation: number
  // Org changes invalidate old metadata replies, but their rotated tokens must still land.
  linkVersion: number
  issued: number
  committed: number
  // Ignore disk after sign-out even if deletion failed.
  signedOut: boolean
}

export type CloudSessionTicket = { sequence: number; generation: number; linkVersion: number }

export type CloudSessionServerReply = {
  cloud?: TopoProfileCloudSummary
  organizations?: TopoCloudOrgSummary[]
  capabilities: TopoCloudCapabilities
}

const owners = new Map<string, SessionOwnerState>()

function ownerOf(profileId: string, userDataPath: string): SessionOwnerState {
  const key = topoCloudSessionKey(profileId, userDataPath)
  let owner = owners.get(key)
  if (!owner) {
    owner = { generation: 0, linkVersion: 0, issued: 0, committed: 0, signedOut: false }
    owners.set(key, owner)
  }
  return owner
}

function isSameOrgAsLink(
  profileId: string,
  userDataPath: string,
  cloud: TopoProfileCloudSummary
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
  cloud: TopoProfileCloudSummary | undefined,
  capabilities: TopoCloudCapabilities
): TopoProfileListState {
  const orgChanged = cloud && !isSameOrgAsLink(profileId, userDataPath, cloud)
  const list = linkTopoProfileToCloud(profileId, cloud, userDataPath, capabilities)
  if (orgChanged) {
    owner.linkVersion++
  }
  return list
}

export function readCloudSession(
  profileId: string,
  userDataPath: string
): TopoCloudSessionReadResult {
  if (ownerOf(profileId, userDataPath).signedOut) {
    return { status: 'missing', persistence: 'none' }
  }
  return readTopoCloudSession(profileId, userDataPath)
}

/** Take before requests whose replies mutate the session. */
export function takeCloudSessionTicket(
  profileId: string,
  userDataPath: string
): CloudSessionTicket {
  const owner = ownerOf(profileId, userDataPath)
  return { sequence: ++owner.issued, generation: owner.generation, linkVersion: owner.linkVersion }
}

export function sessionFromExchange(exchange: TopoCloudSessionExchangeResponse): TopoCloudSession {
  return {
    accessToken: exchange.accessToken,
    refreshToken: exchange.refreshToken,
    expiresAt: exchange.expiresAt,
    organizations: exchange.organizations,
    capabilities: exchange.capabilities,
    identity: { userId: exchange.cloud.userId, cloudProfileId: exchange.cloud.cloudProfileId },
    wakeToken: exchange.wakeToken
  }
}

/** `requireSealed` refuses memory-only and plaintext saves instead of falling back. */
export function signInCloudSession(
  profileId: string,
  userDataPath: string,
  exchange: TopoCloudSessionExchangeResponse,
  options: { requireSealed?: boolean } = {}
): void {
  saveTopoCloudSession(profileId, userDataPath, sessionFromExchange(exchange), options)
  invalidateCloudSessionChanges(profileId, userDataPath)
  ownerOf(profileId, userDataPath).signedOut = false
}

/** Puts back the session an unfinished account change replaced; with none, signs out. */
export function restoreCloudSession(
  profileId: string,
  userDataPath: string,
  previous: TopoCloudSessionReadResult
): void {
  if (previous.status === 'found') {
    try {
      saveTopoCloudSession(profileId, userDataPath, previous.session)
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
  ownerOf(profileId, userDataPath).signedOut = true
  try {
    clearTopoCloudSession(profileId, userDataPath)
  } catch {
    // `signedOut` already hides the file, so a revoked token is never read back.
  }
}

// Clear only the token that failed; losing refresh racers must not erase the winner’s session.
export function signOutRevokedCloudSession(
  profileId: string,
  userDataPath: string,
  failed: TopoCloudSession
): boolean {
  const current = readCloudSession(profileId, userDataPath)
  if (current.status !== 'found' || current.session.refreshToken !== failed.refreshToken) {
    return false
  }
  try {
    // Persist the unexpected sign-out event id and flush any pending agent-CLI lock in one index write.
    linkTopoProfileToCloud(profileId, undefined, userDataPath, undefined, {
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
  spent: TopoCloudSession,
  rotated: TopoCloudSessionExchangeResponse
): TopoCloudSession | null {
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
    wakeToken: rotated.wakeToken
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
  saveTopoCloudSession(profileId, userDataPath, next, { spentOnFailure: true })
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
): TopoProfileListState | null {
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
  saveTopoCloudSession(profileId, userDataPath, {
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
): TopoProfileListState | null {
  return commitServerReply(profileId, userDataPath, ticket, reply, true)
}

/** Refuse capability replies if the org link moved after the ticket. */
export function commitCloudSessionCapabilities(
  profileId: string,
  userDataPath: string,
  ticket: CloudSessionTicket,
  reply: CloudSessionServerReply
): TopoProfileListState | null {
  return commitServerReply(profileId, userDataPath, ticket, reply, false)
}

export function flushUnsavedCloudSessions(): void {
  flushUnsavedTopoCloudSessions()
}
