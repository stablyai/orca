import type { PackRepackMaintenanceOutcome } from '../../../../shared/git/maintenance/repo-pack-index-maintenance-policy'

/** What one attempt learned about the repo, for telemetry. */
export type PackRepackFacts = {
  blockedBy?: 'shallow' | 'maintenance_lock' | 'gc_pid'
  shallow?: boolean
  partialClone?: boolean
  packsBefore?: number
  packsAfter?: number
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
  run: (options: {
    allowShallow: boolean
    facts: PackRepackFacts
  }) => Promise<PackRepackMaintenanceOutcome>
): Promise<PackRepackMaintenanceOutcome> {
  const allowShallow = policy?.isShallowRepackEnabled() ?? false
  const facts: PackRepackFacts = {}
  const startedAt = performance.now()
  const outcome = await run({ allowShallow, facts })
  const elapsedMs = performance.now() - startedAt
  policy?.reportAttempt({ repoKey, outcome, allowShallow, facts, elapsedMs })
  return outcome
}
