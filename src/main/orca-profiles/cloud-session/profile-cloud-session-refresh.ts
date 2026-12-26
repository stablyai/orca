import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import type { ActiveOrcaProfileState } from '../profile-index-store'
import {
  orcaCloudSessionKey,
  type OrcaCloudSession,
  type OrcaCloudSessionReadResult
} from './profile-cloud-session-store'
import {
  sessionBelongsToProfile,
  sessionMatchesCloudProfile
} from './profile-cloud-session-identity'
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
  takeForcedRefreshSlot,
  warnIfPossibleRefreshReplay
} from './profile-cloud-refresh-replay-guard'
import { emitOrcaCloudSessionInvalidated } from './profile-cloud-session-invalidation'
import { knownHostInstallationId } from '../../runtime/hosts/platform-probe/host-descriptor'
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

// Only the auth server's own verdict may discard a sign-in; proxies, outages and limits never do.
function isRefreshTokenRejected(error: unknown): boolean {
  return (
    error instanceof OrcaCloudRequestError &&
    error.statusCode === 401 &&
    error.errorCode === 'invalid_refresh_token'
  )
}

// Keyed by token: a previous sign-in's rejection must never reach its replacement.
const inflightCloudSessionRefreshes = new Map<string, Promise<OrcaCloudSession>>()

function refreshAttemptKey(
  profileId: string,
  userDataPath: string,
  session: OrcaCloudSession
): string {
  return `${orcaCloudSessionKey(profileId, userDataPath)}\0${session.refreshToken}`
}

// Retries a failed save before a new refresh waits on the network, but never to join a pending one.
function readForRefresh(
  profileId: string,
  userDataPath: string,
  session: OrcaCloudSession
): OrcaCloudSessionReadResult {
  const isRefreshing = (candidate: OrcaCloudSession): boolean =>
    inflightCloudSessionRefreshes.has(refreshAttemptKey(profileId, userDataPath, candidate))
  return readCloudSession(
    profileId,
    userDataPath,
    (stored) => isRefreshing(stored) || isRefreshing(session)
  )
}

class StaleCloudSessionMutationError extends Error {
  constructor() {
    super('stale_cloud_session_mutation')
  }
}

class CloudSessionGoneError extends Error {}

/** The session that replaced `session`, or null while `session` is still the stored one. */
function replacementSession(
  { profile }: ActiveOrcaProfileState,
  session: OrcaCloudSession,
  current: OrcaCloudSessionReadResult
): OrcaCloudSession | null {
  if (current.status !== 'found') {
    throw new CloudSessionGoneError()
  }
  if (current.session.refreshToken === session.refreshToken) {
    return null
  }
  if (!profile.cloud || !sessionMatchesCloudProfile(current.session, profile.cloud)) {
    throw new StaleCloudSessionMutationError()
  }
  return current.session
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

type CloudSessionRefreshAttempt =
  | { status: 'refreshed'; response: OrcaCloudSessionExchangeResponse }
  | { status: 'rotated-elsewhere'; session: OrcaCloudSession }

function isRetryableCloudRefreshRejection(error: unknown): boolean {
  return error instanceof OrcaCloudRequestError && error.statusCode >= 500
}

async function attemptCloudSessionRefresh(
  key: string,
  config: OrcaCloudAuthConfig,
  active: ActiveOrcaProfileState,
  userDataPath: string,
  session: OrcaCloudSession
): Promise<CloudSessionRefreshAttempt> {
  // The per-install id the connector token is minted for, as this process last read it (share-list
  // reads and sign-in load it first); without one there is no wake token.
  const machineId = knownHostInstallationId(userDataPath)
  for (let attempt = 0; ; attempt++) {
    try {
      const response = await refreshOrcaCloudSession(config, session, machineId)
      forgetAmbiguousRefreshAttempt(key)
      return { status: 'refreshed', response }
    } catch (error) {
      const ambiguous = isAmbiguousCloudRequestFailure(error)
      if (ambiguous) {
        recordAmbiguousRefreshAttempt(key)
      }
      if (attempt > 0 || (!ambiguous && !isRetryableCloudRefreshRejection(error))) {
        throw error
      }
      // An unanswered attempt may have rotated the token; replay it once while the server's
      // rotation grace still returns the successor, instead of after the grace treats it as reuse.
      if (ambiguous) {
        await new Promise((resolve) => setTimeout(resolve, AMBIGUOUS_REFRESH_REPLAY_DELAY_MS))
      }
      // Reuse concurrent rotations instead of replaying the now-spent token.
      const stored = readCloudSession(active.profile.id, userDataPath)
      const replacement = replacementSession(active, session, stored)
      if (replacement) {
        return { status: 'rotated-elsewhere', session: replacement }
      }
    }
  }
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
  const key = refreshAttemptKey(profileId, userDataPath, replacement ?? session)
  const inflight = inflightCloudSessionRefreshes.get(key)
  if (inflight) {
    return inflight
  }
  if (replacement) {
    return replacement
  }
  const task = (async () => {
    if (blocksAmbiguousRefreshReplay(key)) {
      throw new AmbiguousRefreshReplayBlockedError()
    }
    const ticket = takeCloudSessionTicket(profileId, userDataPath)
    const attempt = await attemptCloudSessionRefresh(key, config, active, userDataPath, session)
    if (attempt.status === 'rotated-elsewhere') {
      // Stop advertising the old token before joining its successor, even if a sign-in rolls back.
      inflightCloudSessionRefreshes.delete(key)
      const nextKey = refreshAttemptKey(profileId, userDataPath, attempt.session)
      return inflightCloudSessionRefreshes.get(nextKey) ?? attempt.session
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
    return saved
  })()
  inflightCloudSessionRefreshes.set(key, task)
  try {
    return await task
  } finally {
    if (inflightCloudSessionRefreshes.get(key) === task) {
      inflightCloudSessionRefreshes.delete(key)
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
  const profileId = active.profile.id
  const stored = readCloudSession(profileId, userDataPath)
  if (stored.status !== 'found') {
    return { status: 'reconnect-required' }
  }
  if (
    stored.session.refreshToken === session.refreshToken &&
    !inflightCloudSessionRefreshes.has(refreshAttemptKey(profileId, userDataPath, session))
  ) {
    const { generation } = takeCloudSessionTicket(profileId, userDataPath)
    if (!takeForcedRefreshSlot(orcaCloudSessionKey(profileId, userDataPath), generation)) {
      return { status: 'skipped' }
    }
  }
  return await forceRefreshOrcaCloudSession(config, active, userDataPath, session)
}
