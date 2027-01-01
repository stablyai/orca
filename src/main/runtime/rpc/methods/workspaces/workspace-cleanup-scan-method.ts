import { randomUUID } from 'node:crypto'
import {
  WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT,
  type WorkspaceCleanupScanArgs
} from '#shared/workspace-cleanup/workspace-cleanup'
import { WorkspaceCleanupScanParams } from '#shared/rpc-contract/workspace-cleanup/workspace-cleanup-scan-params'
import { scanWorkspaceCleanup } from '../../../../workspaces/cleanup/scan/workspace-cleanup-scan'
import { hasTargetedWorkspaceCleanupScan } from '../../../../workspaces/cleanup/scan/workspace-cleanup-scan-targets'
import { readWorkspaceCleanupScanSnapshot } from '../../../../workspaces/cleanup/workspace-cleanup-scan-snapshot'
import { persistWorkspaceCleanupScanReply } from '../../../../workspaces/cleanup/workspace-cleanup-scan-reply'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'
import { defineMethod, defineStreamingMethod } from '../../core'

function remoteScanArgs(params: WorkspaceCleanupScanArgs, connectionId?: string) {
  // Older clients have no pass id. Keep their full batches within the usual catalog TTL.
  if (params.catalogPassId || params.worktreeIds?.length !== WORKSPACE_CLEANUP_TARGET_BATCH_LIMIT) {
    return params
  }
  return {
    ...params,
    catalogPassId: `legacy-${connectionId ?? 'local'}-${Boolean(params.refreshActivity)}`
  }
}

/** The same scan desktop IPC runs, over the repos this host owns; clients merge hosts themselves. */
export const WORKSPACE_CLEANUP_SCAN_METHOD = defineMethod({
  name: 'workspaceCleanup.scan',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: WorkspaceCleanupScanParams,
  handler: async (params, { runtime, signal, connectionId }) => {
    // orcad has no renderer filling its PR cache; read stale linked PRs first, bounded (#50758).
    await runtime.parts.commands.hostPRCache?.backfill({
      wait: true,
      signal,
      worktreeIds: params.worktreeIds
    })
    return scanWorkspaceCleanup(
      runtime.parts.host.requireStore(),
      remoteScanArgs(params, connectionId),
      {
        signal,
        getOrchestrationDb: () => runtime.parts.orchestration.getExistingOrchestrationDb(),
        botHoldsRuntime: runtime
      }
    )
  }
})

/** Streams scan progress ticks and final result; closing the stream aborts host work. */
export const WORKSPACE_CLEANUP_SCAN_STREAM_METHOD = defineStreamingMethod({
  name: 'workspaceCleanup.scanStream',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: WorkspaceCleanupScanParams,
  handler: async (params, ctx, emit) => {
    const store = ctx.runtime.parts.host.requireStore()
    const scanArgs = {
      ...remoteScanArgs(params, ctx.connectionId),
      scanId: params.scanId ?? randomUUID()
    }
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
      // orcad has no renderer filling its PR cache; read stale linked PRs first, bounded (#50758).
      await ctx.runtime.parts.commands.hostPRCache?.backfill({
        wait: true,
        signal: controller.signal,
        worktreeIds: params.worktreeIds
      })
      if (stream.isClosed()) {
        return
      }
      const result = await scanWorkspaceCleanup(store, scanArgs, {
        signal: controller.signal,
        getOrchestrationDb: () => ctx.runtime.parts.orchestration.getExistingOrchestrationDb(),
        botHoldsRuntime: ctx.runtime,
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
      const snapshotDirectory = store.getProfileStorageDirectory()
      const reply =
        !targeted && snapshotDirectory
          ? await persistWorkspaceCleanupScanReply(snapshotDirectory, scanArgs, result)
          : result
      if (stream.isClosed()) {
        return
      }
      emit({ kind: 'result', result: reply })
    } catch (error) {
      // Client disconnect or cancel aborted host work; nothing remains to answer.
      if (controller.signal.aborted && stream.isClosed()) {
        return
      }
      throw error
    } finally {
      stream.close()
    }
  }
})

/** The host's last broad scan snapshot, persisted by its own scans. */
export const WORKSPACE_CLEANUP_CACHED_SCAN_METHOD = defineMethod({
  name: 'workspaceCleanup.getCachedScan',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: null,
  handler: (_params, { runtime }) => {
    const snapshotDirectory = runtime.parts.host.requireStore().getProfileStorageDirectory()
    return snapshotDirectory ? readWorkspaceCleanupScanSnapshot(snapshotDirectory) : null
  }
})

export const WORKSPACE_CLEANUP_SCAN_METHODS = [
  WORKSPACE_CLEANUP_SCAN_METHOD,
  WORKSPACE_CLEANUP_SCAN_STREAM_METHOD,
  WORKSPACE_CLEANUP_CACHED_SCAN_METHOD
] as const
