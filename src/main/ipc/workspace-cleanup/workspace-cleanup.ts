import { ipcMain } from 'electron'
import type { Store } from '../../persistence/loading-store/store'
import type { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import type {
  WorkspaceCleanupDismissArgs,
  WorkspaceCleanupScanArgs,
  WorkspaceCleanupScanResult,
  WorkspaceCleanupSnapshotPruneBatchArgs,
  WorkspaceCleanupSnapshotPruneRecordArgs
} from '../../../shared/workspace-cleanup/workspace-cleanup'
import { parseExecutionHostId } from '../../../shared/execution-host/execution-host'
import { applyWorkspaceCleanupDismissArgs } from '../../../shared/workspace-cleanup/workspace-cleanup-ui-state'
import type { WorkspaceCleanupPRBackfillRuntime } from './workspace-cleanup-pr-backfill'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import { hasTargetedWorkspaceCleanupScan } from './workspace-cleanup-scan-targets'

// Module scope preserves old-window scan cancellation across handler re-registration.
const activeScans = new Map<string, AbortController>()
// Separate legacy/full-list lanes by sender and mode, matching renderer scan ownership.
const broadScanControllersBySenderMode = new Map<string, AbortController>()

function getBroadScanModeKey(senderId: number, args: WorkspaceCleanupScanArgs): string {
  return `${senderId}\0${args.includeAllWorkspaces === true}`
}

export function registerWorkspaceCleanupHandlers(
  store: Store,
  getOrchestrationDb?: () => OrchestrationDb | null,
  prBackfillRuntime?: WorkspaceCleanupPRBackfillRuntime & {
    orchestrationDbStartupOpened?: () => Promise<void>
  }
): void {
  const snapshotDirectory = store.getProfileStorageDirectory()
  ipcMain.removeHandler('workspaceCleanup:scan')
  ipcMain.removeHandler('workspaceCleanup:cancelScan')
  ipcMain.removeHandler('workspaceCleanup:getCachedScan')
  ipcMain.removeHandler('workspaceCleanup:dismiss')
  ipcMain.removeHandler('workspaceCleanup:clearDismissals')
  ipcMain.removeHandler('workspaceCleanup:beginRemovalSnapshotPruneBatch')
  ipcMain.removeHandler('workspaceCleanup:recordRemovalSnapshotPrune')
  ipcMain.removeHandler('workspaceCleanup:finishRemovalSnapshotPruneBatch')

  ipcMain.handle(
    'workspaceCleanup:scan',
    async (event, args?: WorkspaceCleanupScanArgs): Promise<WorkspaceCleanupScanResult> => {
      const scanArgs = args ?? {}
      const sender = event.sender
      const scanKey = getWorkspaceCleanupScanKey(sender.id, scanArgs.scanId)
      const controller = new AbortController()
      if (scanKey) {
        activeScans.set(scanKey, controller)
      }
      const targeted = hasTargetedWorkspaceCleanupScan(scanArgs)
      const broadScanKey = getBroadScanModeKey(sender.id, scanArgs)
      if (!targeted) {
        // Same-sender, same-mode refreshes supersede expensive work whose result would be discarded.
        broadScanControllersBySenderMode.get(broadScanKey)?.abort()
        broadScanControllersBySenderMode.set(broadScanKey, controller)
      }
      // Window retirement must cancel scan work, not merely mute its progress.
      const lifetime = abortWhenRendererGone(sender)
      lifetime.signal.addEventListener('abort', () => controller.abort(), { once: true })
      try {
        if (prBackfillRuntime) {
          // Hidden rows aren't polled by the sidebar; refresh stale linked PRs first, bounded.
          const { backfillWorkspaceCleanupPRCache } =
            await import('./workspace-cleanup-pr-backfill')
          await backfillWorkspaceCleanupPRCache({
            store,
            runtime: prBackfillRuntime,
            worktreeId: scanArgs.worktreeId,
            worktreeIds: scanArgs.worktreeIds,
            signal: controller.signal
          })
        }
        await prBackfillRuntime?.orchestrationDbStartupOpened?.().catch(() => {})
        const { scanWorkspaceCleanup } = await import('./workspace-cleanup-scan')
        const result = await scanWorkspaceCleanup(store, scanArgs, {
          signal: controller.signal,
          getOrchestrationDb,
          onProgress: scanArgs.scanId
            ? (progress) => {
                if (!controller.signal.aborted && !sender.isDestroyed()) {
                  sender.send('workspaceCleanup:scanProgress', progress)
                }
              }
            : undefined
        })
        // Persist only fleet scans: even empty targeted results would wipe the broad snapshot.
        if (!targeted) {
          void import('../../workspaces/cleanup/workspace-cleanup-scan-snapshot').then(
            ({ persistWorkspaceCleanupScanResult }) =>
              persistWorkspaceCleanupScanResult(snapshotDirectory, scanArgs, result)
          )
        }
        return result
      } finally {
        lifetime.dispose()
        if (scanKey && activeScans.get(scanKey) === controller) {
          activeScans.delete(scanKey)
        }
        if (!targeted && broadScanControllersBySenderMode.get(broadScanKey) === controller) {
          broadScanControllersBySenderMode.delete(broadScanKey)
        }
      }
    }
  )

  ipcMain.handle('workspaceCleanup:cancelScan', (event, scanId: string): boolean => {
    const scanKey = getWorkspaceCleanupScanKey(event.sender.id, scanId)
    const controller = scanKey ? activeScans.get(scanKey) : undefined
    if (!controller || controller.signal.aborted) {
      return false
    }
    controller.abort()
    return true
  })

  ipcMain.handle(
    'workspaceCleanup:getCachedScan',
    async (): Promise<WorkspaceCleanupScanResult | null> => {
      const { readWorkspaceCleanupScanSnapshot } =
        await import('../../workspaces/cleanup/workspace-cleanup-scan-snapshot')
      return readWorkspaceCleanupScanSnapshot(snapshotDirectory)
    }
  )

  ipcMain.handle('workspaceCleanup:dismiss', (_event, args: WorkspaceCleanupDismissArgs) => {
    store.updateUI({
      workspaceCleanup: {
        dismissals: applyWorkspaceCleanupDismissArgs(
          store.getUI().workspaceCleanup?.dismissals,
          args
        )
      }
    })
  })

  ipcMain.handle('workspaceCleanup:clearDismissals', () => {
    store.updateUI({ workspaceCleanup: { dismissals: {} } })
  })

  ipcMain.handle(
    'workspaceCleanup:beginRemovalSnapshotPruneBatch',
    async (_event, args: WorkspaceCleanupSnapshotPruneBatchArgs) => {
      if (isSnapshotPruneBatchId(args?.batchId)) {
        const { beginWorkspaceCleanupRemovalSnapshotPruneBatch } =
          await import('../../workspaces/cleanup/workspace-cleanup-removal-snapshot-prune')
        beginWorkspaceCleanupRemovalSnapshotPruneBatch(snapshotDirectory, args)
      }
    }
  )

  ipcMain.handle(
    'workspaceCleanup:recordRemovalSnapshotPrune',
    async (_event, args: WorkspaceCleanupSnapshotPruneRecordArgs) => {
      if (
        isSnapshotPruneBatchId(args?.batchId) &&
        typeof args?.worktreeId === 'string' &&
        args.worktreeId.length > 0 &&
        (args.executionHostId === undefined || parseExecutionHostId(args.executionHostId))
      ) {
        const { recordWorkspaceCleanupRemovalSnapshotPrune } =
          await import('../../workspaces/cleanup/workspace-cleanup-removal-snapshot-prune')
        recordWorkspaceCleanupRemovalSnapshotPrune(snapshotDirectory, args)
      }
    }
  )

  ipcMain.handle(
    'workspaceCleanup:finishRemovalSnapshotPruneBatch',
    async (_event, args: WorkspaceCleanupSnapshotPruneBatchArgs) => {
      if (isSnapshotPruneBatchId(args?.batchId)) {
        const { finishWorkspaceCleanupRemovalSnapshotPruneBatch } =
          await import('../../workspaces/cleanup/workspace-cleanup-removal-snapshot-prune')
        return finishWorkspaceCleanupRemovalSnapshotPruneBatch(snapshotDirectory, args)
      }
      return undefined
    }
  )
}

function isSnapshotPruneBatchId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
}

function getWorkspaceCleanupScanKey(senderId: number, scanId: unknown): string | null {
  return typeof scanId === 'string' && scanId.length > 0 && scanId.length <= 128
    ? `${senderId}\0${scanId}`
    : null
}
