import type { PackRepackMaintenanceOutcome } from '../../../../shared/git/maintenance/repo-pack-index-maintenance-policy'

/** What one attempt learned about the repo, for telemetry. */
export type PackRepackFacts = {
  blockedBy?: 'shallow' | 'maintenance_lock' | 'gc_pid' | 'missing_object'
  shallow?: boolean
  partialClone?: boolean
  packsBefore?: number
  packsAfter?: number
}

/** Git stops when a branch needs an object the clone lacks; Orca never downloads it during a repack. */
export function isMissingObjectError(error: unknown): boolean {
  return /bad (?:(?:tree|blob|commit) )?object|missing (?:tree|blob|commit)|could not parse object|unable to read (?:tree|[0-9a-f]{40})/i.test(
    [String(error), error instanceof Error && 'stderr' in error ? String(error.stderr) : ''].join(
      '\n'
    )
  )
}

export type PackRepackAttempt = {
  repoKey: string
  outcome: PackRepackMaintenanceOutcome
  allowShallow: boolean
  facts: PackRepackFacts
  elapsedMs: number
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
  return outcome
}
