import type { WorkspaceCleanupScanResult } from '../../../shared/workspace-cleanup/workspace-cleanup'
import {
  isWslDistroNotRunningRefusal,
  wslStoppedRefusalDistro
} from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

export function refusedRepoKey(repoId: string, executionHostId: string | undefined): string {
  return `${executionHostId ?? 'local'}\0${repoId}`
}

/** Each refused repo with the distro WSL said is not running, if it said so. */
export function refusedRepos(
  result: Pick<WorkspaceCleanupScanResult, 'errors'>
): Map<string, string | undefined> {
  return new Map(
    result.errors
      .filter((error) => isWslDistroNotRunningRefusal(error.message))
      .map((error) => [
        refusedRepoKey(error.repoId, error.executionHostId),
        wslStoppedRefusalDistro(error.message)
      ])
  )
}

/** The scan's reply waits for the snapshot only when it must carry a refused repo's kept rows. */
export function scanRefusedStoppedWslRepo(result: WorkspaceCleanupScanResult): boolean {
  return refusedRepos(result).size > 0
}

/**
 * A repo refused for a stopped WSL distro was not scanned, so a broad scan keeps its last
 * snapshot rows instead of dropping them. Reads the snapshot only when some repo was refused.
 */
export async function withRefusedRepoRowsKept(
  result: WorkspaceCleanupScanResult,
  readPrevious: () => Promise<WorkspaceCleanupScanResult | null>
): Promise<WorkspaceCleanupScanResult> {
  const refused = refusedRepos(result)
  if (refused.size === 0) {
    return result
  }
  const previous = await readPrevious()
  // Its Git state is unverified while the distro is stopped, so the row can't be removed.
  const kept = (previous?.candidates ?? [])
    .filter((candidate) => refused.has(refusedRepoKey(candidate.repoId, candidate.executionHostId)))
    .map((candidate) => ({
      ...candidate,
      blockers: [...new Set([...candidate.blockers, 'wsl-stopped' as const])],
      git: {
        ...candidate.git,
        stoppedWslDistro: refused.get(refusedRepoKey(candidate.repoId, candidate.executionHostId))
      }
    }))
  return kept.length === 0 ? result : { ...result, candidates: [...result.candidates, ...kept] }
}
