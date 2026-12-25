// Lost refresh replies may have rotated the token; replay can revoke the entire token family.

// Briefly block retry loops after ambiguous rotation to avoid replay storms.
export const AMBIGUOUS_REFRESH_REPLAY_DELAY_MS = 10_000
const AMBIGUOUS_REFRESH_ATTEMPTS_MAX_ENTRIES = 512

// Attempt times by profile and refresh token, so one sign-in's attempts never affect another's.
const ambiguousRefreshAttempts = new Map<string, number>()
const expiredAmbiguousRefreshAttempts = new Map<string, number>()

function pruneAmbiguousRefreshAttempts(now: number, preserveKey?: string): void {
  for (const [key, attemptedAt] of ambiguousRefreshAttempts) {
    if (key === preserveKey) {
      continue
    }
    if (now - attemptedAt >= AMBIGUOUS_REFRESH_REPLAY_DELAY_MS) {
      ambiguousRefreshAttempts.delete(key)
      expiredAmbiguousRefreshAttempts.set(key, attemptedAt)
    }
  }
  while (expiredAmbiguousRefreshAttempts.size > AMBIGUOUS_REFRESH_ATTEMPTS_MAX_ENTRIES) {
    const oldest = expiredAmbiguousRefreshAttempts.keys().next()
    if (oldest.done) {
      return
    }
    expiredAmbiguousRefreshAttempts.delete(oldest.value)
  }
  while (ambiguousRefreshAttempts.size > AMBIGUOUS_REFRESH_ATTEMPTS_MAX_ENTRIES) {
    const oldest = ambiguousRefreshAttempts.keys().next()
    if (oldest.done) {
      return
    }
    ambiguousRefreshAttempts.delete(oldest.value)
  }
}

export class AmbiguousRefreshReplayBlockedError extends Error {
  constructor() {
    super('orca_cloud_refresh_replay_blocked')
    this.name = 'AmbiguousRefreshReplayBlockedError'
  }
}

export function recordAmbiguousRefreshAttempt(key: string, now = Date.now()): void {
  pruneAmbiguousRefreshAttempts(now)
  ambiguousRefreshAttempts.delete(key)
  expiredAmbiguousRefreshAttempts.delete(key)
  ambiguousRefreshAttempts.set(key, now)
  pruneAmbiguousRefreshAttempts(now)
}

// Forget resolved token fates so later unrelated 401s are not misclassified.
export function forgetAmbiguousRefreshAttempt(key: string): void {
  ambiguousRefreshAttempts.delete(key)
  expiredAmbiguousRefreshAttempts.delete(key)
}

export function wasRefreshAmbiguouslyAttempted(key: string): boolean {
  return ambiguousRefreshAttempts.has(key) || expiredAmbiguousRefreshAttempts.has(key)
}

export function blocksAmbiguousRefreshReplay(key: string, now = Date.now()): boolean {
  const attemptedAt = ambiguousRefreshAttempts.get(key)
  if (attemptedAt === undefined) {
    pruneAmbiguousRefreshAttempts(now)
    return false
  }
  if (now < attemptedAt) {
    // A clock rollback must not resurrect an already-expired replay window.
    ambiguousRefreshAttempts.delete(key)
    return false
  }
  if (now - attemptedAt >= AMBIGUOUS_REFRESH_REPLAY_DELAY_MS) {
    // Retain evidence after unblocking so later 401s can still be classified as possible replay.
    ambiguousRefreshAttempts.delete(key)
    expiredAmbiguousRefreshAttempts.set(key, attemptedAt)
    pruneAmbiguousRefreshAttempts(now)
    return false
  }
  pruneAmbiguousRefreshAttempts(now, key)
  // A permanent block would sign out users whose token was never spent.
  return now - attemptedAt < AMBIGUOUS_REFRESH_REPLAY_DELAY_MS
}

// Distinguish genuine revocation from ambiguous refresh replay without logging tokens.
export function warnIfPossibleRefreshReplay(key: string): void {
  if (!wasRefreshAmbiguouslyAttempted(key)) {
    return
  }
  console.warn(
    '[orca-cloud] orca_cloud_refresh_possible_replay: refresh rejected 401 for a token whose earlier attempt never answered'
  )
}

// An operation that keeps answering 401 must not rotate the token on every call.
const FORCED_REFRESH_BACKOFF_MS = 5 * 60_000
const lastForcedRefresh = new Map<string, { generation: number; at: number }>()

export function takeForcedRefreshSlot(key: string, generation: number, now = Date.now()): boolean {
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
