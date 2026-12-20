import type { WorkspaceCleanupScanResult } from '../../../shared/workspace-cleanup/workspace-cleanup'
import { isWslDistroNotRunningRefusal } from '../../../shared/remote-runtime/wsl-hosts/wsl-distro-not-running-refusal'

function repoKey(repoId: string, executionHostId: string | undefined): string {
  return `${executionHostId ?? 'local'}\0${repoId}`
}

/**
 * A repo refused for a stopped WSL distro (E9) was not scanned, so a broad scan keeps its last
 * snapshot rows instead of dropping them. Reads the snapshot only when some repo was refused.
 */
export async function withRefusedRepoRowsKept(
  result: WorkspaceCleanupScanResult,
  readPrevious: () => Promise<WorkspaceCleanupScanResult | null>
): Promise<WorkspaceCleanupScanResult> {
  const refused = new Set(
    result.errors
      .filter((error) => isWslDistroNotRunningRefusal(error.message))
      .map((error) => repoKey(error.repoId, error.executionHostId))
  )
  if (refused.size === 0) {
    return result
  }
  const previous = await readPrevious()
  const kept = (previous?.candidates ?? []).filter((candidate) =>
    refused.has(repoKey(candidate.repoId, candidate.executionHostId))
  )
  return kept.length === 0 ? result : { ...result, candidates: [...result.candidates, ...kept] }
}
