import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import type { ActiveOrcaProfileState } from '../profile-index-store'
import {
  orcaCloudSessionKey,
  type OrcaCloudSession,
  type OrcaCloudSessionReadResult
} from './profile-cloud-session-store'
import { sessionBelongsToProfile } from './profile-cloud-session-identity'
import {
  isAmbiguousCloudRequestFailure,
  OrcaCloudRequestError
} from '../cloud-auth/profile-cloud-client'
import {
  attemptCloudSessionRefresh,
  CloudSessionGoneError,
  isRetryableCloudRefreshRejection,
  refreshAttemptKey,
  replacementSession,
  StaleCloudSessionMutationError
} from './profile-cloud-refresh-attempt'
import {
  AmbiguousRefreshReplayBlockedError,
  blocksAmbiguousRefreshReplay,
  forgetAmbiguousRefreshAttempt,
  warnIfPossibleRefreshReplay
} from './profile-cloud-refresh-replay-guard'
import { emitOrcaCloudSessionInvalidated } from './profile-cloud-session-invalidation'
import {
  commitCloudSessionRotation,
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

const forcedRefreshGenerations = new Map<string, number>()

function resetBackoffForNewSignIn(key: string, generation: number): void {
  if (forcedRefreshGenerations.get(key) !== generation) {
    forcedRefreshSlots.delete(key)
    forcedRefreshGenerations.set(key, generation)
  }
}

// Keyed by token: a previous sign-in's rejection must never reach its replacement.
type ProfileRefreshes = Map<string, Promise<OrcaCloudSession>>
const refreshesByToken = new Map<string, ProfileRefreshes>()

function forgetPendingRefresh(token: string, key: string, pending: ProfileRefreshes): void {
  pending.delete(key)
  if (pending.size === 0 && refreshesByToken.get(token) === pending) {
    refreshesByToken.delete(token)
  }
}

// Retries a failed save before a new refresh waits on the network, but never to join a pending one.
function readForRefresh(
  profileId: string,
  userDataPath: string,
  session: OrcaCloudSession
): OrcaCloudSessionReadResult {
  const key = orcaCloudSessionKey(profileId, userDataPath)
  const isRefreshing = (candidate: OrcaCloudSession): boolean =>
    refreshesByToken.get(candidate.refreshToken)?.has(key) === true
  return readCloudSession(
    profileId,
    userDataPath,
    (stored) => isRefreshing(stored) || isRefreshing(session)
  )
}

function clearCloudSessionIfUnchanged(
  profileId: string,
  userDataPath: string,
  failed: OrcaCloudSession
): void {
  if (!signOutRevokedCloudSession(profileId, userDataPath, failed)) {
    return
  }
  forgetAmbiguousRefreshAttempt(refreshAttemptKey(profileId, userDataPath, failed))
  // Invalidate the renderer’s cached Connected state immediately.
  emitOrcaCloudSessionInvalidated()
}

async function refreshStoredCloudSession(
  config: OrcaCloudAuthConfig,
  active: ActiveOrcaProfileState,
  userDataPath: string,
  session: OrcaCloudSession
): Promise<OrcaCloudSession> {
  const { id: profileId, cloud: linked } = active.profile
  if (!linked) {
    throw new StaleCloudSessionMutationError()
  }
  const stored = readForRefresh(profileId, userDataPath, session)
  const replacement = replacementSession(active, session, stored)
  // The replacement's stored access token may itself have just received a 401.
  const key = orcaCloudSessionKey(profileId, userDataPath)
  const token = (replacement ?? session).refreshToken
  const pending: ProfileRefreshes = refreshesByToken.get(token) ?? new Map()
  const inflight = pending.get(key)
  if (inflight) {
    return inflight
  }
  if (replacement) {
    return replacement
  }
  const task = (async () => {
    const attemptKey = refreshAttemptKey(profileId, userDataPath, session)
    if (blocksAmbiguousRefreshReplay(attemptKey)) {
      throw new AmbiguousRefreshReplayBlockedError()
    }
    const ticket = takeCloudSessionTicket(profileId, userDataPath)
    const attempt = await attemptCloudSessionRefresh(
      attemptKey,
      config,
      userDataPath,
      session,
      () => replacementSession(active, session, readCloudSession(profileId, userDataPath))
    )
    if (attempt.status === 'rotated-elsewhere') {
      // Stop advertising the old token before joining its successor, even if a sign-in rolls back.
      forgetPendingRefresh(token, key, pending)
      return refreshesByToken.get(attempt.session.refreshToken)?.get(key) ?? attempt.session
    }
    const refreshed = attempt.response
    if (
      refreshed.cloud.userId !== linked.userId ||
      refreshed.cloud.cloudProfileId !== linked.cloudProfileId
    ) {
      throw new StaleCloudSessionMutationError()
    }
    const saved = commitCloudSessionRotation(profileId, userDataPath, ticket, session, refreshed)
    if (!saved) {
      throw new StaleCloudSessionMutationError()
    }
    const slot = forcedRefreshSlots.get(key)
    if (slot) {
      slot.unanswered = 0
    }
    return saved
  })()
  pending.set(key, task)
  refreshesByToken.set(token, pending)
  try {
    return await task
  } finally {
    if (pending.get(key) === task) {
      forgetPendingRefresh(token, key, pending)
    }
  }
}

export async function readFreshOrcaCloudSession(
  config: OrcaCloudAuthConfig,
  active: ActiveOrcaProfileState,
  userDataPath: string
): Promise<FreshCloudSessionResult> {
  const session = readCloudSession(active.profile.id, userDataPath)
  if (
    session.status !== 'found' ||
    !sessionBelongsToProfile(session.session, active.profile.cloud)
  ) {
    return { status: 'reconnect-required' }
  }
  if (!shouldRefreshCloudSession(session.session)) {
    return { status: 'found', session: session.session }
  }
  return forceRefreshOrcaCloudSession(config, active, userDataPath, session.session)
}

export async function forceRefreshOrcaCloudSession(
  config: OrcaCloudAuthConfig,
  active: ActiveOrcaProfileState,
  userDataPath: string,
  session: OrcaCloudSession
): Promise<FreshCloudSessionResult> {
  try {
    return {
      status: 'found',
      session: await refreshStoredCloudSession(config, active, userDataPath, session)
    }
  } catch (error) {
    if (isRefreshTokenRejected(error)) {
      warnIfPossibleRefreshReplay(refreshAttemptKey(active.profile.id, userDataPath, session))
      clearCloudSessionIfUnchanged(active.profile.id, userDataPath, session)
      return { status: 'reconnect-required' }
    }
    if (error instanceof CloudSessionGoneError) {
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
  // Token rotation keeps the generation. Signing in again must not replay an earlier write.
  const { generation } = takeCloudSessionTicket(active.profile.id, userDataPath)
  const run = (current: OrcaCloudSession): Promise<T> => {
    if (takeCloudSessionTicket(active.profile.id, userDataPath).generation !== generation) {
      throw new StaleCloudSessionMutationError()
    }
    return operation(current)
  }
  const session = await readFreshOrcaCloudSession(config, active, userDataPath)
  if (session.status !== 'found') {
    return { status: 'reconnect-required' }
  }
  try {
    return { status: 'ok', value: await run(session.session) }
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
    return { status: 'ok', value: await run(refreshed.session) }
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
  session: OrcaCloudSession
): Promise<FreshCloudSessionResult | { status: 'skipped' }> {
  const key = orcaCloudSessionKey(active.profile.id, userDataPath)
  const stored = readCloudSession(active.profile.id, userDataPath)
  if (stored.status !== 'found') {
    return { status: 'reconnect-required' }
  }
  const { generation } = takeCloudSessionTicket(active.profile.id, userDataPath)
  resetBackoffForNewSignIn(key, generation)
  const inflightCloudSessionRefreshes: ProfileRefreshes =
    refreshesByToken.get(session.refreshToken) ?? new Map()
  const rotatedSince =
    stored.status === 'found' && stored.session.refreshToken !== session.refreshToken
  if (rotatedSince || inflightCloudSessionRefreshes.has(key)) {
    return await forceRefreshOrcaCloudSession(config, active, userDataPath, session)
  }
  const slot = takeForcedRefreshSlot(key)
  if (!slot) {
    return { status: 'skipped' }
  }
  try {
    return await forceRefreshOrcaCloudSession(config, active, userDataPath, session)
  } catch (error) {
    if (isAmbiguousCloudRequestFailure(error) || isRetryableCloudRefreshRejection(error)) {
      shortenUnansweredBackoff(slot, error)
    }
    throw error
  }
}
