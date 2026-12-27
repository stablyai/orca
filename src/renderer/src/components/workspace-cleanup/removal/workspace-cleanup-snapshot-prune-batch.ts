import { createNonSecureContextUuid as createBrowserUuid } from '../../../../../shared/identifiers/non-secure-context-uuid'

export type WorkspaceCleanupSnapshotPruneBatch = {
  batchId: string
  begin: () => Promise<void>
  finish: () => Promise<void>
}

export function createWorkspaceCleanupSnapshotPruneBatch():
  | WorkspaceCleanupSnapshotPruneBatch
  | undefined {
  const begin = window.api.workspaceCleanup.beginRemovalSnapshotPruneBatch
  const record = window.api.workspaceCleanup.recordRemovalSnapshotPrune
  const finish = window.api.workspaceCleanup.finishRemovalSnapshotPruneBatch
  if (typeof begin !== 'function' || typeof record !== 'function' || typeof finish !== 'function') {
    return undefined
  }
  const batchId = createBrowserUuid()
  return {
    batchId,
    begin: () => begin({ batchId }),
    finish: () => finish({ batchId })
  }
}

export async function trySnapshotPruneBatchStep(
  batch: WorkspaceCleanupSnapshotPruneBatch,
  step: 'begin' | 'finish'
): Promise<boolean> {
  try {
    await batch[step]()
    return true
  } catch (error) {
    console.warn(`Failed to ${step} workspace cleanup snapshot prune batch:`, error)
    return false
  }
}
