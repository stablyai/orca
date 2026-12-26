import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import type { HeldLockIndexAttempt } from '../git/refs/maintenance/repo-pack-index-held-lock-policy'
import { track } from './client'

type Props = EventProps<'git_pack_index_held_lock'>

const HOUR_MS = 60 * 60_000
// The job retries while Git's lock is held, so each result is sent once per clone per app run.
const sent = new Set<string>()

export function reportGitPackIndexHeldLock(attempt: HeldLockIndexAttempt): void {
  const { repoKey, enabled, outcome, blockedBy, unindexedPacks, lockAgeMs, elapsedMs } = attempt
  const key = [repoKey, enabled, outcome, blockedBy].join('\0')
  if (sent.has(key)) {
    return
  }
  const lockAge: Props['lock_age_bucket'] =
    lockAgeMs < HOUR_MS
      ? '10m_1h'
      : lockAgeMs < 6 * HOUR_MS
        ? '1h_6h'
        : lockAgeMs < 24 * HOUR_MS
          ? '6h_24h'
          : 'gte_24h'
  const didBuild = outcome !== 'would_write' && outcome !== 'blocked'
  const wasSent = track('git_pack_index_held_lock', {
    enabled,
    outcome,
    ...(blockedBy ? { blocked_by: blockedBy } : {}),
    unindexed_packs_bucket:
      unindexedPacks < 2048 ? '512_2047' : unindexedPacks < 8192 ? '2048_8191' : 'gte_8192',
    lock_age_bucket: lockAge,
    ...(didBuild
      ? {
          elapsed_ms_bucket:
            elapsedMs < 10_000 ? 'lt_10s' : elapsedMs < 60_000 ? '10s_1m' : 'gte_1m'
        }
      : {})
  })
  if (wasSent) {
    sent.add(key)
  }
}
