import type {
  WorkspaceCleanupScanArgs,
  WorkspaceCleanupScanResult
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import { scanRefusedStoppedWslRepo } from './workspace-cleanup-refused-repo-rows'
import { persistWorkspaceCleanupScanResult } from './workspace-cleanup-scan-snapshot'

/**
 * Persists a fleet scan and returns its reply. A repo refused for a stopped WSL distro was not
 * scanned, so the reply waits for the snapshot and carries that repo's kept rows (E9).
 */
export function persistWorkspaceCleanupScanReply(
  snapshotDirectory: string,
  args: WorkspaceCleanupScanArgs,
  result: WorkspaceCleanupScanResult
): Promise<WorkspaceCleanupScanResult> {
  const persisted = persistWorkspaceCleanupScanResult(snapshotDirectory, args, result)
  return scanRefusedStoppedWslRepo(result) ? persisted : Promise.resolve(result)
}
