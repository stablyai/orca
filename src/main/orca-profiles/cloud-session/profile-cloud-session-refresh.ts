import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import type { ActiveOrcaProfileState } from '../profile-index-store'
import {
  currentDesktopSession,
  orcaCloudSessionKey,
  pendingSessionSave,
  usesDesktopSessionPort,
  settleSessionSaves,
  type OrcaCloudSession,
  type OrcaCloudSessionReadResult
} from './profile-cloud-session-store'
import { sessionBelongsToProfile } from './profile-cloud-session-identity'
import {
  isAmbiguousCloudRequestFailure,
  OrcaCloudRequestError,
  refreshOrcaCloudSession
} from '../cloud-auth/profile-cloud-client'
import type { OrcaCloudSessionExchangeResponse } from './profile-cloud-session-exchange'
import {
  AMBIGUOUS_REFRESH_REPLAY_DELAY_MS,
  AmbiguousRefreshReplayBlockedError,
  blocksAmbiguousRefreshReplay,
  forgetAmbiguousRefreshAttempt,
  recordAmbiguousRefreshAttempt,
  wasRefreshTokenAmbiguouslyAttempted
} from './profile-cloud-refresh-replay-guard'
import { emitOrcaCloudSessionInvalidated } from './profile-cloud-session-invalidation'
import { knownHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'
import {
  commitCloudSessionRotation,
  loadCloudSessionOnMiss,
  readCloudSession,
  signOutRevokedCloudSession,
  takeCloudSessionTicket
} from './profile-cloud-session-owner'

const CLOUD_SESSION_REFRESH_SKEW_MS = 60_000

export type FreshCloudSessionResult =
  | { status: 'found'; session: OrcaCloudSession }
  | { status: 'reconnect-required' }

export type CloudSessionOperationResult<T> =
  | { status: 'ok'; value: T }
  | { status: 'reconnect-required' }

function shouldRefreshCloudSession(session: OrcaCloudSession, now = Date.now()): boolean {
  return session.expiresAt <= now + CLOUD_SESSION_REFRESH_SKEW_MS
}

// A 403 is a permission answer, never an expired token, so only a 401 may force a refresh.
function isAccessTokenRejected(error: unknown): boolean {
  return error instanceof OrcaCloudRequestError && error.statusCode === 401
}

// An operation that keeps answering 401 must not rotate the token on every call.
const FORCED_REFRESH_BACKOFF_MS = 5 * 60_000
// One without a usable answer proved nothing, so it may be tried sooner; doubles up to the backoff.
const UNANSWERED_FORCED_REFRESH_BACKOFF_MS = 30_000

/** `team-changed`: Relay has another team for the account. Every computer of a team can find that at
 *  once, so it asks once per backoff, answered or not, and never repeats a 5xx. */
export type ForcedRefreshReason = 'token-rejected' | 'team-changed'

type ForcedRefreshSlot = { at: number; backoffMs: number; unanswered: number }
const forcedRefreshSlots = new Map<string, ForcedRefreshSlot>()

function takeForcedRefreshSlot(key: string, now = Date.now()): ForcedRefreshSlot | null {
  const last = forcedRefreshSlots.get(key)
  // A clock rollback must not stretch the backoff.
  if (last && now >= last.at && now - last.at < last.backoffMs) {
    return null
  }
  const slot = {
    at: now,
    backoffMs: FORCED_REFRESH_BACKOFF_MS,
    unanswered: last?.unanswered ?? 0
  }
  forcedRefreshSlots.set(key, slot)
  return slot
}

function shortenUnansweredBackoff(slot: ForcedRefreshSlot, error: unknown): void {
  const retryAfterMs = error instanceof OrcaCloudRequestError ? (error.retryAfterMs ?? 0) : 0
  slot.at = Date.now()
  slot.backoffMs = Math.min(
    FORCED_REFRESH_BACKOFF_MS,
    Math.max(UNANSWERED_FORCED_REFRESH_BACKOFF_MS * 2 ** slot.unanswered, retryAfterMs)
  )
  slot.unanswered++
}

// Only the auth server's own verdict may discard a sign-in; proxies, outages and limits never do.
function isRefreshTokenRejected(error: unknown): boolean {
  return (
    error instanceof OrcaCloudRequestError &&
    error.statusCode === 401 &&
    error.errorCode === 'invalid_refresh_token'
  )
}

const inflightCloudSessionRefreshes = new Map<string, Promise<OrcaCloudSession>>()

// The single flight also covers the replay delay. Only a sent request can rotate the token.
const rotating = new Map<string, PromiseWithResolvers<void>>()

function finishRotation(key: string): void {
  rotating.get(key)?.resolve()
  rotating.delete(key)
}

export async function settleCloudSessions(): Promise<void> {
  let saved: boolean
  do {
    await Promise.all(Array.from(rotating.values(), (rotation) => rotation.promise))
    saved = await settleSessionSaves()
  } while (rotating.size)
  if (!saved) {
    throw new Error('orca_cloud_session_save_failed')
  }
}

class StaleCloudSessionMutationError extends Error {
  constructor() {
    super('stale_cloud_session_mutation')
  }
}

function clearCloudSessionIfUnchanged(
  profileId: string,
  userDataPath: string,
  failed: OrcaCloudSession
): void {
  if (!signOutRevokedCloudSession(profileId, userDataPath, failed)) {
    return
  }
  forgetAmbiguousRefreshAttempt(orcaCloudSessionKey(profileId, userDataPath))
  // Invalidate the renderer’s cached Connected state immediately.
  emitOrcaCloudSessionInvalidated()
}

// Distinguish genuine revocation from ambiguous refresh replay without logging tokens.
function warnIfPossibleRefreshReplay(
  profileId: string,
  userDataPath: string,
  failed: OrcaCloudSession
): void {
  const key = orcaCloudSessionKey(profileId, userDataPath)
  if (!wasRefreshTokenAmbiguouslyAttempted(key, failed.refreshToken)) {
    return
  }
  console.warn(
    '[orca-cloud] orca_cloud_refresh_possible_replay: refresh rejected 401 for a token whose earlier attempt never answered'
  )
}

type CloudSessionRefreshAttempt =
  | { status: 'refreshed'; response: OrcaCloudSessionExchangeResponse }
  | { status: 'rotated-elsewhere'; session: OrcaCloudSession }

function isRetryableCloudRefreshRejection(error: unknown): boolean {
  return error instanceof OrcaCloudRequestError && error.statusCode >= 500
}

function sessionAfterSave(
  key: string,
  stored: OrcaCloudSessionReadResult
): OrcaCloudSession | undefined | Promise<OrcaCloudSession | undefined> {
  return (
    pendingSessionSave(key)?.then(() => currentDesktopSession(key)) ??
    (stored.status === 'found' ? stored.session : undefined)
  )
}

async function attemptCloudSessionRefresh(
  key: string,
  config: OrcaCloudAuthConfig,
  active: ActiveOrcaProfileState,
  userDataPath: string,
  session: OrcaCloudSession,
  reason: ForcedRefreshReason | undefined
): Promise<CloudSessionRefreshAttempt> {
  // The per-install id the connector token is minted for, as this process last read it (share-list
  // reads and sign-in load it first); without one there is no wake token.
  const machineId = knownHostInstallationId(userDataPath)
  for (let attempt = 0; ; attempt++) {
    try {
      if (usesDesktopSessionPort() && !rotating.has(key)) {
        rotating.set(key, Promise.withResolvers<void>())
      }
      const response = await refreshOrcaCloudSession(config, session, machineId)
      forgetAmbiguousRefreshAttempt(key)
      return { status: 'refreshed', response }
    } catch (error) {
      const ambiguous = isAmbiguousCloudRequestFailure(error)
      if (ambiguous) {
        finishRotation(key)
        recordAmbiguousRefreshAttempt(key, session.refreshToken)
      }
      const repeatable = reason !== 'team-changed' && isRetryableCloudRefreshRejection(error)
      if (attempt > 0 || (!ambiguous && !repeatable)) {
        throw error
      }
      // An unanswered attempt may have rotated the token; replay it once while the server's
      // rotation grace still returns the successor, instead of after the grace treats it as reuse.
      if (ambiguous) {
        await new Promise((resolve) => setTimeout(resolve, AMBIGUOUS_REFRESH_REPLAY_DELAY_MS))
      }
      // Reuse concurrent rotations instead of replaying the now-spent token.
      const result = sessionAfterSave(key, readCloudSession(active.profile.id, userDataPath))
      const current = result instanceof Promise ? await result : result
      if (current && current.refreshToken !== session.refreshToken) {
        return { status: 'rotated-elsewhere', session: current }
      }
    }
  }
}

async function refreshStoredCloudSession(
  config: OrcaCloudAuthConfig,
  active: ActiveOrcaProfileState,
  userDataPath: string,
  session: OrcaCloudSession,
  reason?: ForcedRefreshReason
): Promise<OrcaCloudSession> {
  // Single-flight rotating tokens: a duplicate POST can revoke the whole family.
  const key = orcaCloudSessionKey(active.profile.id, userDataPath)
  const inflight = inflightCloudSessionRefreshes.get(key)
  if (inflight) {
    return inflight
  }
  const task = (async () => {
    const result = sessionAfterSave(key, readCloudSession(active.profile.id, userDataPath))
    const current = result instanceof Promise ? await result : result
    if (current && current.refreshToken !== session.refreshToken) {
      return current
    }
    if (!active.profile.cloud) {
      throw new StaleCloudSessionMutationError()
    }
    if (blocksAmbiguousRefreshReplay(key, session.refreshToken)) {
      throw new AmbiguousRefreshReplayBlockedError()
    }
    const linked = active.profile.cloud
    const ticket = takeCloudSessionTicket(active.profile.id, userDataPath)
    const attempt = await attemptCloudSessionRefresh(
      key,
      config,
      active,
      userDataPath,
      session,
      reason
    )
    if (attempt.status === 'rotated-elsewhere') {
      return attempt.session
    }
    const refreshed = attempt.response
    if (
      refreshed.cloud.userId !== linked.userId ||
      refreshed.cloud.cloudProfileId !== linked.cloudProfileId
    ) {
      throw new StaleCloudSessionMutationError()
    }
    const saved = commitCloudSessionRotation(
      active.profile.id,
      userDataPath,
      ticket,
      session,
      refreshed
    )
    if (!saved) {
      throw new StaleCloudSessionMutationError()
    }
    const save = pendingSessionSave(key)
    if (save) {
      await save
      if (currentDesktopSession(key)?.refreshToken !== saved.refreshToken) {
        throw new StaleCloudSessionMutationError()
      }
    }
    const slot = forcedRefreshSlots.get(key)
    if (slot) {
      slot.unanswered = 0
    }
    return saved
  })()
  inflightCloudSessionRefreshes.set(key, task)
  try {
    return await task
  } finally {
    finishRotation(key)
    inflightCloudSessionRefreshes.delete(key)
  }
}

export async function readFreshOrcaCloudSession(
  config: OrcaCloudAuthConfig,
  active: ActiveOrcaProfileState,
  userDataPath: string
): Promise<FreshCloudSessionResult> {
  const load = usesDesktopSessionPort() && loadCloudSessionOnMiss(active.profile.id, userDataPath)
  if (load) {
    await load
  }
  const key = orcaCloudSessionKey(active.profile.id, userDataPath)
  const result = sessionAfterSave(key, readCloudSession(active.profile.id, userDataPath))
  const session = result instanceof Promise ? await result : result
  if (!session || !sessionBelongsToProfile(session, active.profile.cloud)) {
    return { status: 'reconnect-required' }
  }
  if (!shouldRefreshCloudSession(session)) {
    return { status: 'found', session }
  }
  try {
    return {
      status: 'found',
      session: await refreshStoredCloudSession(config, active, userDataPath, session)
    }
  } catch (error) {
    if (isRefreshTokenRejected(error)) {
      warnIfPossibleRefreshReplay(active.profile.id, userDataPath, session)
      clearCloudSessionIfUnchanged(active.profile.id, userDataPath, session)
      return { status: 'reconnect-required' }
    }
    throw error
  }
}

export async function forceRefreshOrcaCloudSession(
  config: OrcaCloudAuthConfig,
  active: ActiveOrcaProfileState,
  userDataPath: string,
  session: OrcaCloudSession,
  reason?: ForcedRefreshReason
): Promise<FreshCloudSessionResult> {
  try {
    return {
      status: 'found',
      session: await refreshStoredCloudSession(config, active, userDataPath, session, reason)
    }
  } catch (error) {
    if (isRefreshTokenRejected(error)) {
      warnIfPossibleRefreshReplay(active.profile.id, userDataPath, session)
      clearCloudSessionIfUnchanged(active.profile.id, userDataPath, session)
      return { status: 'reconnect-required' }
    }
    throw error
  }
}

export async function runWithFreshOrcaCloudSession<T>(
  config: OrcaCloudAuthConfig,
  active: ActiveOrcaProfileState,
  userDataPath: string,
  operation: (session: OrcaCloudSession) => Promise<T>
): Promise<CloudSessionOperationResult<T>> {
  const session = await readFreshOrcaCloudSession(config, active, userDataPath)
  if (session.status !== 'found') {
    return { status: 'reconnect-required' }
  }
  try {
    return { status: 'ok', value: await operation(session.session) }
  } catch (error) {
    if (!isAccessTokenRejected(error)) {
      throw error
    }
    const refreshed = await refreshAfterRejectedAccessToken(
      config,
      active,
      userDataPath,
      session.session
    )
    if (refreshed.status === 'skipped') {
      throw error
    }
    if (refreshed.status !== 'found') {
      return { status: 'reconnect-required' }
    }
    // The auth server just accepted this session, so a second rejection is the operation's error.
    return { status: 'ok', value: await operation(refreshed.session) }
  }
}

/**
 * After a 401 for `session`'s access token: reuses a rotation that already happened or is in
 * flight, else starts one at most once per backoff per session, shared by every caller.
 */
export async function refreshAfterRejectedAccessToken(
  config: OrcaCloudAuthConfig,
  active: ActiveOrcaProfileState,
  userDataPath: string,
  session: OrcaCloudSession,
  reason: ForcedRefreshReason = 'token-rejected'
): Promise<FreshCloudSessionResult | { status: 'skipped' }> {
  const key = orcaCloudSessionKey(active.profile.id, userDataPath)
  const stored = readCloudSession(active.profile.id, userDataPath)
  const rotatedSince =
    stored.status === 'found' && stored.session.refreshToken !== session.refreshToken
  if (rotatedSince || inflightCloudSessionRefreshes.has(key)) {
    return await forceRefreshOrcaCloudSession(config, active, userDataPath, session, reason)
  }
  const slot = takeForcedRefreshSlot(reason === 'team-changed' ? `${key}\0team` : key)
  if (!slot) {
    return { status: 'skipped' }
  }
  try {
    return await forceRefreshOrcaCloudSession(config, active, userDataPath, session, reason)
  } catch (error) {
    const unanswered =
      isAmbiguousCloudRequestFailure(error) || isRetryableCloudRefreshRejection(error)
    if (unanswered && reason !== 'team-changed') {
      shortenUnansweredBackoff(slot, error)
    }
    throw error
  }
}
