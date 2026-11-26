import { randomUUID } from 'node:crypto'
import { WorkspaceCleanupScanParams } from '../../../../../shared/rpc-contract/workspace-cleanup/workspace-cleanup-scan-params'
import { WorkspaceCleanupScanCancelledError } from '../../../../ipc/workspace-cleanup/workspace-cleanup-scan-primitives'
import { scanWorkspaceCleanup } from '../../../../ipc/workspace-cleanup/workspace-cleanup-scan'
import { hasTargetedWorkspaceCleanupScan } from '../../../../ipc/workspace-cleanup/workspace-cleanup-scan-targets'
import {
  persistWorkspaceCleanupScanResult,
  readWorkspaceCleanupScanSnapshot
} from '../../../../workspaces/cleanup/workspace-cleanup-scan-snapshot'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'
import { defineMethod, defineStreamingMethod } from '../../core'

/** The same scan desktop IPC runs, over the repos this host owns; clients merge hosts themselves. */
export const WORKSPACE_CLEANUP_SCAN_METHOD = defineMethod({
  name: 'workspaceCleanup.scan',
  permission: 'workspace',
  params: WorkspaceCleanupScanParams,
  handler: async (params, { runtime, signal }) => {
    // orcad has no renderer filling its PR cache; read stale linked PRs first, bounded (#50758).
    await runtime.hostPRCache?.backfill({ wait: true, signal, worktreeIds: params.worktreeIds })
    return scanWorkspaceCleanup(runtime.requireStore(), params, {
      signal,
      getOrchestrationDb: () => runtime.getExistingOrchestrationDb()
    })
  }
})

/** The desktop scan's progress ticks and result on one stream; closing the stream cancels the scan. */
export const WORKSPACE_CLEANUP_SCAN_STREAM_METHOD = defineStreamingMethod({
  name: 'workspaceCleanup.scanStream',
  permission: 'workspace',
  params: WorkspaceCleanupScanParams,
  handler: async (params, ctx, emit) => {
    const store = ctx.runtime.requireStore()
    const scanArgs = { ...params, scanId: params.scanId ?? randomUUID() }
    const controller = new AbortController()
    const frame = ctx.requestId ? `:${ctx.requestId}` : ''
    const stream = bindStructuredAgentSessionStream(
      ctx,
      `workspaceCleanup.scanStream:${ctx.connectionId ?? 'local'}${frame}:${scanArgs.scanId}`,
      () => controller.abort()
    )
    if (stream.isClosed()) {
      return
    }
    const targeted = hasTargetedWorkspaceCleanupScan(scanArgs)
    try {
      const result = await scanWorkspaceCleanup(store, scanArgs, {
        signal: controller.signal,
        getOrchestrationDb: () => ctx.runtime.getExistingOrchestrationDb(),
        onProgress: (progress) => {
          if (!stream.isClosed()) {
            emit({ kind: 'progress', progress })
          }
        }
      })
      if (stream.isClosed()) {
        return
      }
      // Persist only fleet scans: even empty targeted results would wipe the broad snapshot.
      const snapshotDirectory = store.getProfileStorageDirectory?.()
      if (!targeted && snapshotDirectory) {
        void persistWorkspaceCleanupScanResult(snapshotDirectory, scanArgs, result)
      }
      emit({ kind: 'result', result })
    } catch (error) {
      // The client going away cancels the scan; nothing is left to answer.
      if (!(error instanceof WorkspaceCleanupScanCancelledError) || !stream.isClosed()) {
        throw error
      }
    } finally {
      stream.close()
    }
  }
})

/** The host's last fleet scan, persisted by its own scans; clients render it while a fresh scan runs. */
export const WORKSPACE_CLEANUP_CACHED_SCAN_METHOD = defineMethod({
  name: 'workspaceCleanup.getCachedScan',
  permission: 'workspace',
  params: null,
  handler: (_params, { runtime }) => {
    const snapshotDirectory = runtime.requireStore().getProfileStorageDirectory?.()
    return snapshotDirectory ? readWorkspaceCleanupScanSnapshot(snapshotDirectory) : null
  }
})
