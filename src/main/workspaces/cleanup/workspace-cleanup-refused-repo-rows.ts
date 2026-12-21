import type { WorkspaceCleanupScanResult } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { isWslDistroNotRunningRefusal } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

function repoKey(repoId: string, executionHostId: string | undefined): string {
  return `${executionHostId ?? 'local'}\0${repoId}`
}

function refusedRepoKeys(result: WorkspaceCleanupScanResult): Set<string> {
  return new Set(
    result.errors
      .filter((error) => isWslDistroNotRunningRefusal(error.message))
      .map((error) => repoKey(error.repoId, error.executionHostId))
  )
}

/** The scan's reply waits for the snapshot only when it must carry a refused repo's kept rows. */
export function scanRefusedStoppedWslRepo(result: WorkspaceCleanupScanResult): boolean {
  return refusedRepoKeys(result).size > 0
}

/**
 * A repo refused for a stopped WSL distro (E9) was not scanned, so a broad scan keeps its last
 * snapshot rows instead of dropping them. Reads the snapshot only when some repo was refused.
 */
export async function withRefusedRepoRowsKept(
  result: WorkspaceCleanupScanResult,
  readPrevious: () => Promise<WorkspaceCleanupScanResult | null>
): Promise<WorkspaceCleanupScanResult> {
  const refused = refusedRepoKeys(result)
  if (refused.size === 0) {
    return result
  }
  const previous = await readPrevious()
  // Its Git state is unverified while the distro is stopped, so the row can't be removed (E9).
  const kept = (previous?.candidates ?? [])
    .filter((candidate) => refused.has(repoKey(candidate.repoId, candidate.executionHostId)))
    .map((candidate) =>
      candidate.blockers.includes('wsl-stopped')
        ? candidate
        : { ...candidate, blockers: [...candidate.blockers, 'wsl-stopped' as const] }
    )
  return kept.length === 0 ? result : { ...result, candidates: [...result.candidates, ...kept] }
}
