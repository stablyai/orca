import type { EventProps } from '../../shared/telemetry/telemetry-event-classification'
import type { PackRepackAttempt } from '../git/refs/maintenance/repo-pack-repack-policy'
import { PACK_REPACK_THRESHOLD } from '../git/refs/maintenance/repo-pack-repack-maintenance'
import { track } from './client'

type Props = EventProps<'git_pack_repack'>

const RAN: ReadonlySet<string> = new Set(['repacked', 'repacked_unindexed', 'no_progress'])
// A blocked repo is retried every few minutes, so each reason is sent once per app run.
const blockedSent = new Set<string>()

function packBucket(packs: number | undefined): Props['packs_before_bucket'] {
  if (packs === undefined) {
    return undefined
  }
  return packs < 128
    ? 'lt_128'
    : packs < 512
      ? '128_511'
      : packs < 2048
        ? '512_2047'
        : packs < 8192
          ? '2048_8191'
          : 'gte_8192'
}

function elapsedBucket(ms: number): Props['elapsed_ms_bucket'] {
  return ms < 10_000
    ? 'lt_10s'
    : ms < 60_000
      ? '10s_1m'
      : ms < 600_000
        ? '1m_10m'
        : ms < 3_600_000
          ? '10m_1h'
          : 'gte_1h'
}

export function reportGitPackRepack({ repoKey, outcome, facts, ...attempt }: PackRepackAttempt) {
  // The count is unknown only when the pack folder could not be read in time.
  if (
    outcome === 'below_threshold' ||
    outcome === 'below_severe_threshold' ||
    (facts.packsBefore === undefined
      ? outcome !== 'probe_timed_out'
      : facts.packsBefore < PACK_REPACK_THRESHOLD)
  ) {
    return
  }
  const blockedKey = [repoKey, outcome, facts.blockedBy, attempt.allowShallow].join('\0')
  if (blockedSent.has(blockedKey)) {
    return
  }
  const blockedBy =
    facts.blockedBy ?? (outcome === 'protected' || outcome === 'deferred' ? 'other' : undefined)
  const sent = track('git_pack_repack', {
    outcome,
    ...(blockedBy ? { blocked_by: blockedBy } : {}),
    ...(facts.shallow === undefined ? {} : { shallow: facts.shallow }),
    ...(facts.partialClone === undefined ? {} : { partial_clone: facts.partialClone }),
    shallow_repack_enabled: attempt.allowShallow,
    packs_before_bucket: packBucket(facts.packsBefore),
    packs_after_bucket: packBucket(facts.packsAfter),
    elapsed_ms_bucket: elapsedBucket(attempt.elapsedMs)
  })
  if (sent && !RAN.has(outcome)) {
    blockedSent.add(blockedKey)
  }
}
