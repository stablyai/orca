import { getAppEnvironment } from '../../../shared/app-lifecycle/app-environment'
import { pairingEnvironmentId } from '../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { IpcHandleRegistrar } from '../lazy-ipc-handle-group'
import { WORKSPACE_CLEANUP_IPC_CHANNELS } from '../../../shared/backend/backend-worktree-ipc-channels'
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
import type { WorkspaceCleanupPRBackfillRuntime } from '../../workspaces/cleanup/scan/workspace-cleanup-pr-backfill'
import type { WorkspaceCleanupBotHoldsRuntime } from '../../workspaces/cleanup/scan/workspace-cleanup-scan-bot-holds'
import { abortWhenRendererGone } from '../renderer-requests/renderer-lifetime-abort'
import { hasTargetedWorkspaceCleanupScan } from '../../workspaces/cleanup/scan/workspace-cleanup-scan-targets'

type WorkspaceCleanupIpcRegistrar = IpcHandleRegistrar & {
  removeHandler?: (channel: string) => void
}

// Module scope preserves old-window scan cancellation across handler re-registration.
const activeScans = new Map<string, AbortController>()
// Separate legacy/full-list lanes by sender and mode, matching renderer scan ownership.
const broadScanControllersBySenderMode = new Map<string, AbortController>()

function getBroadScanModeKey(senderId: number, args: WorkspaceCleanupScanArgs): string {
  return `${senderId}\0${args.includeAllWorkspaces === true}`
}

export function registerWorkspaceCleanupHandlers(
  store: Store,
  getOrchestrationDb: (() => OrchestrationDb | null) | undefined,
  prBackfillRuntime:
    | (WorkspaceCleanupPRBackfillRuntime & WorkspaceCleanupBotHoldsRuntime)
    | undefined,
  ipc: WorkspaceCleanupIpcRegistrar
): () => void {
  const snapshotDirectory = store.getProfileStorageDirectory()
  const registrationControllers = new Set<AbortController>()
  for (const channel of WORKSPACE_CLEANUP_IPC_CHANNELS) {
    ipc.removeHandler?.(channel)
  }

  ipc.handle(
    'workspaceCleanup:scan',
    async (event, args?: WorkspaceCleanupScanArgs): Promise<WorkspaceCleanupScanResult> => {
      const scanArgs = args ?? {}
      const sender = event.sender
      const scanKey = getWorkspaceCleanupScanKey(sender.id, scanArgs.scanId)
      const controller = new AbortController()
      registrationControllers.add(controller)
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
            await import('../../workspaces/cleanup/scan/workspace-cleanup-pr-backfill')
          await backfillWorkspaceCleanupPRCache({
            store,
            runtime: prBackfillRuntime,
            worktreeId: scanArgs.worktreeId,
            worktreeIds: scanArgs.worktreeIds,
            signal: controller.signal
          })
        }
        const { scanWorkspaceCleanup } =
          await import('../../workspaces/cleanup/scan/workspace-cleanup-scan')
        const result = await scanWorkspaceCleanup(store, scanArgs, {
          signal: controller.signal,
          getOrchestrationDb,
          botHoldsRuntime: prBackfillRuntime,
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
          const { persistWorkspaceCleanupScanReply } =
            await import('../../workspaces/cleanup/workspace-cleanup-scan-reply')
          return await persistWorkspaceCleanupScanReply(snapshotDirectory, scanArgs, result)
        }
        return result
      } finally {
        lifetime.dispose()
        registrationControllers.delete(controller)
        if (scanKey && activeScans.get(scanKey) === controller) {
          activeScans.delete(scanKey)
        }
        if (!targeted && broadScanControllersBySenderMode.get(broadScanKey) === controller) {
          broadScanControllersBySenderMode.delete(broadScanKey)
        }
      }
    }
  )

  ipc.handle('workspaceCleanup:cancelScan', (event, scanId: string): boolean => {
    const scanKey = getWorkspaceCleanupScanKey(event.sender.id, scanId)
    const controller = scanKey ? activeScans.get(scanKey) : undefined
    if (!controller || controller.signal.aborted) {
      return false
    }
    controller.abort()
    return true
  })

  ipc.handle(
    'workspaceCleanup:getCachedScan',
    async (): Promise<WorkspaceCleanupScanResult | null> => {
      const { readWorkspaceCleanupScanSnapshot } =
        await import('../../workspaces/cleanup/workspace-cleanup-scan-snapshot')
      return readWorkspaceCleanupScanSnapshot(snapshotDirectory)
    }
  )

  ipc.handle('workspaceCleanup:dismiss', (_event, args: WorkspaceCleanupDismissArgs) => {
    store.updateUI({
      workspaceCleanup: {
        dismissals: applyWorkspaceCleanupDismissArgs(
          store.getUI().workspaceCleanup?.dismissals,
          args
        )
      }
    })
  })

  ipc.handle('workspaceCleanup:clearDismissals', () => {
    store.updateUI({ workspaceCleanup: { dismissals: {} } })
  })

  ipc.handle(
    'workspaceCleanup:beginRemovalSnapshotPruneBatch',
    async (_event, args: WorkspaceCleanupSnapshotPruneBatchArgs) => {
      if (isSnapshotPruneBatchId(args?.batchId)) {
        const { beginWorkspaceCleanupRemovalSnapshotPruneBatch } =
          await import('../../workspaces/cleanup/workspace-cleanup-removal-snapshot-prune')
        beginWorkspaceCleanupRemovalSnapshotPruneBatch(snapshotDirectory, args)
      }
    }
  )

  ipc.handle(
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
        if (args.pairing) {
          const { resolveEnvironment } =
            await import('../../../shared/remote-runtime/host-store/runtime-environment-store')
          const id = pairingEnvironmentId(args.pairing.environmentId)
          const current = await resolveEnvironment(getAppEnvironment().getPath('userData'), id)
          if (
            current.id !== id ||
            (current.pairingRevision ?? current.createdAt) !== args.pairing.revision
          ) {
            return
          }
        }
        recordWorkspaceCleanupRemovalSnapshotPrune(snapshotDirectory, args)
      }
    }
  )

  ipc.handle(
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

  return () => {
    for (const controller of registrationControllers) {
      controller.abort()
    }
    registrationControllers.clear()
    for (const channel of WORKSPACE_CLEANUP_IPC_CHANNELS) {
      ipc.removeHandler?.(channel)
    }
  }
}

function isSnapshotPruneBatchId(value: unknown): value is string {
  return typeof value === 'string' && value.length > 0 && value.length <= 128
}

function getWorkspaceCleanupScanKey(senderId: number, scanId: unknown): string | null {
  return typeof scanId === 'string' && scanId.length > 0 && scanId.length <= 128
    ? `${senderId}\0${scanId}`
    : null
}
