import type { OrcaCloudAuthConfig } from '../cloud-auth/profile-cloud-auth-config'
import type { ActiveOrcaProfileState } from '../profile-index-store'
import { orcaCloudSessionKey, type OrcaCloudSession } from './profile-cloud-session-store'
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
  wasRefreshAmbiguouslyAttempted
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

type ActiveProfile = Pick<ActiveOrcaProfileState, 'profile'>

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
const lastForcedRefresh = new Map<string, { generation: number; at: number }>()

function takeForcedRefreshSlot(key: string, generation: number, now = Date.now()): boolean {
  const last = lastForcedRefresh.get(key)
  // A clock rollback must not stretch the backoff.
  if (
    last &&
    last.generation === generation &&
    now >= last.at &&
    now - last.at < FORCED_REFRESH_BACKOFF_MS
  ) {
    return false
  }
  lastForcedRefresh.set(key, { generation, at: now })
  return true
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

/** Whether a rotation of `session`'s token is still being answered. */
export function isCloudSessionRefreshInFlight(
  profileId: string,
  userDataPath: string,
  session: OrcaCloudSession
): boolean {
  return inflightCloudSessionRefreshes.has(refreshAttemptKey(profileId, userDataPath, session))
}

class StaleCloudSessionMutationError extends Error {
  constructor() {
    super('stale_cloud_session_mutation')
  }
}

class CloudSessionGoneError extends Error {}

/** The session that replaced `session`, or null while `session` is still the stored one. */
function readReplacementSession(
  { profile }: ActiveProfile,
  userDataPath: string,
  session: OrcaCloudSession
): OrcaCloudSession | null {
  const current = readCloudSession(profile.id, userDataPath)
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

// Distinguish genuine revocation from ambiguous refresh replay without logging tokens.
function warnIfPossibleRefreshReplay(
  profileId: string,
  userDataPath: string,
  failed: OrcaCloudSession
): void {
  if (!wasRefreshAmbiguouslyAttempted(refreshAttemptKey(profileId, userDataPath, failed))) {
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

async function attemptCloudSessionRefresh(
  key: string,
  config: OrcaCloudAuthConfig,
  active: ActiveProfile,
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
      const replacement = readReplacementSession(active, userDataPath, session)
      if (replacement) {
        return { status: 'rotated-elsewhere', session: replacement }
      }
    }
  }
}

async function refreshStoredCloudSession(
  config: OrcaCloudAuthConfig,
  active: ActiveProfile,
  userDataPath: string,
  session: OrcaCloudSession
): Promise<OrcaCloudSession> {
  const { id: profileId, cloud: linked } = active.profile
  if (!linked) {
    throw new StaleCloudSessionMutationError()
  }
  const replacement = readReplacementSession(active, userDataPath, session)
  if (replacement) {
    return replacement
  }
  // Single-flight rotating tokens: a duplicate POST can revoke the whole family.
  const key = refreshAttemptKey(profileId, userDataPath, session)
  const inflight = inflightCloudSessionRefreshes.get(key)
  if (inflight) {
    return inflight
  }
  const task = (async () => {
    if (blocksAmbiguousRefreshReplay(key)) {
      throw new AmbiguousRefreshReplayBlockedError()
    }
    const ticket = takeCloudSessionTicket(profileId, userDataPath)
    const attempt = await attemptCloudSessionRefresh(key, config, active, userDataPath, session)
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
    inflightCloudSessionRefreshes.delete(key)
  }
}

export async function readFreshOrcaCloudSession(
  config: OrcaCloudAuthConfig,
  active: ActiveProfile,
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
  active: ActiveProfile,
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
      warnIfPossibleRefreshReplay(active.profile.id, userDataPath, session)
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
  active: ActiveProfile,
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
  active: ActiveProfile,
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
