import type {
  WorkspaceCleanupFailure,
  WorkspaceCleanupRemoveResult
} from '@/store/slices/workspace-cleanup/workspace-cleanup-removal'
import { showWorkspaceCleanupRemovalResultToasts } from './workspace-cleanup-removal-toasts'

export function reportLateWorkspaceCleanupResult(
  result: WorkspaceCleanupRemoveResult,
  onLateResult: ((result: WorkspaceCleanupRemoveResult) => void) | undefined,
  pendingSettlementFailures?: ReadonlySet<WorkspaceCleanupFailure>,
  canReportFailure?: (identity: string) => boolean
): void {
  try {
    onLateResult?.(result)
  } catch (callbackError) {
    console.error('Workspace cleanup late result callback failed', callbackError)
  }
  showWorkspaceCleanupRemovalResultToasts(result, pendingSettlementFailures, canReportFailure)
}

/** No row callback settles a superseded row, and a batch can outlast the provisional ceiling; settle it as it lands. */
export function reportLateWorkspaceCleanupSupersession(
  lateResult: WorkspaceCleanupRemoveResult,
  onLateResult: ((result: WorkspaceCleanupRemoveResult) => void) | undefined
): void {
  const { supersededIdentities } = lateResult
  if (supersededIdentities && supersededIdentities.length > 0) {
    reportLateWorkspaceCleanupResult(
      { removedIds: [], removedIdentities: [], failures: [], supersededIdentities },
      onLateResult
    )
  }
}

export function removeArrayEntry<T>(entries: T[], entry: T): void {
  const index = entries.indexOf(entry)
  if (index !== -1) {
    entries.splice(index, 1)
  }
}
