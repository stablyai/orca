import type { PackRepackMaintenanceOutcome } from '../../../../shared/git/maintenance/repo-pack-index-maintenance-policy'

/** What one attempt learned about the repo, for telemetry. */
export type PackRepackFacts = {
  blockedBy?:
    | 'shallow'
    | 'maintenance_lock'
    | 'gc_pid'
    | 'missing_object'
    | 'disk_full'
    | 'out_of_memory'
    | 'other'
  /** How long the `maintenance.lock` that blocked this attempt had been held. */
  lockAgeMs?: number
  shallow?: boolean
  partialClone?: boolean
  packsBefore?: number
  packsAfter?: number
  /** Set when the attempt stopped waiting while Git kept repacking; settles with the real result. */
  lateFinish?: Promise<PackRepackLateFinish>
}

export type PackRepackLateFinish = {
  outcome: PackRepackMaintenanceOutcome
  blockedBy?: PackRepackFacts['blockedBy']
  packsAfter?: number
}

/** Names the failures worth telling apart. */
export function repackFailureCause(
  error: unknown
): 'missing_object' | 'disk_full' | 'out_of_memory' | 'other' {
  const text = [
    String(error),
    error instanceof Error && 'stderr' in error ? String(error.stderr) : ''
  ].join('\n')
  if (/no space left on device|disk quota exceeded/i.test(text)) {
    return 'disk_full'
  }
  if (/out of memory|cannot allocate memory|mmap failed/i.test(text)) {
    return 'out_of_memory'
  }
  // Git stops when a branch needs an object the clone lacks; Orca never downloads it during a repack.
  return /bad (?:(?:tree|blob|commit) )?object|missing (?:tree|blob|commit)|could not parse object|unable to read (?:tree|[0-9a-f]{40})/i.test(
    text
  )
    ? 'missing_object'
    : 'other'
}

export type PackRepackAttempt = {
  repoKey: string
  outcome: PackRepackMaintenanceOutcome
  allowShallow: boolean
  facts: PackRepackFacts
  elapsedMs: number
  /** True for the second report of a repack that outlived its attempt. */
  finishedLate?: boolean
}

type RepoPackRepackPolicy = {
  /** The user's experimental choice to repack shallow clones; read before each attempt. */
  isShallowRepackEnabled: () => boolean
  reportAttempt: (attempt: PackRepackAttempt) => void
}

let policy: RepoPackRepackPolicy | null = null

export function setRepoPackRepackPolicy(next: RepoPackRepackPolicy | null): void {
  policy = next
}

/** Runs one attempt under the user's choice and reports how it went. */
export async function attemptRepoPackRepack(
  repoKey: string,
  packsBefore: number | undefined,
  run: (options: {
    allowShallow: boolean
    facts: PackRepackFacts
  }) => Promise<PackRepackMaintenanceOutcome>
): Promise<PackRepackMaintenanceOutcome> {
  const allowShallow = policy?.isShallowRepackEnabled() ?? false
  const facts: PackRepackFacts = { packsBefore }
  const startedAt = performance.now()
  const outcome = await run({ allowShallow, facts })
  const elapsedMs = performance.now() - startedAt
  policy?.reportAttempt({ repoKey, outcome, allowShallow, facts, elapsedMs })
  void facts.lateFinish?.then(({ outcome: lateOutcome, blockedBy, packsAfter }) =>
    policy?.reportAttempt({
      repoKey,
      outcome: lateOutcome,
      allowShallow,
      facts: { ...facts, lateFinish: undefined, blockedBy, packsAfter },
      elapsedMs: performance.now() - startedAt,
      finishedLate: true
    })
  )
  return outcome
}
