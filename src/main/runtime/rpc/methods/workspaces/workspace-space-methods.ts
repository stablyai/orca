import { randomUUID } from 'node:crypto'
import {
  WorkspaceSpaceAnalysisPageParams,
  WorkspaceSpaceScanParams
} from '../../../../../shared/rpc-contract/workspace-space/workspace-space-params'
import {
  fitsWorkspaceSpaceSingleFrame,
  sliceWorkspaceSpaceAnalysisPage
} from '../../../../../shared/workspace-disk-space/workspace-space-analysis-page'
import type {
  WorkspaceSpaceAnalysis,
  WorkspaceSpaceAnalysisPageResponse,
  WorkspaceSpaceAnalyzeResult,
  WorkspaceSpaceAnalyzeStreamFrame,
  WorkspaceSpaceScanProgress,
  WorkspaceSpaceWorktreeMeasurement
} from '../../../../../shared/workspace-disk-space/workspace-space-types'
import { readHostOwnedWorkspaceSpaceAnalysisSnapshot } from '../../../../workspaces/space-analysis/workspace-space-analysis-snapshot'
import { WorkspaceSpaceScanCancelledError } from '../../../../workspaces/space-analysis/workspace-space-scan-control'
import { bindStructuredAgentSessionStream } from '../structured-sessions/subscriptions/structured-agent-session-status-stream'
import { defineMethod, defineStreamingMethod, type RpcContext } from '../../core'
import {
  readPagedWorkspaceSpaceAnalysisPage,
  storePagedWorkspaceSpaceAnalysis
} from './workspace-space-paged-store'
import { runSharedHostWorkspaceSpaceScan } from './workspace-space-shared-scan'

const PROGRESS_EMIT_INTERVAL_MS = 100

type ActiveScanEntry = {
  connectionId: string | undefined
  controller: AbortController
}

const activeScansByRuntime = new WeakMap<object, Map<string, ActiveScanEntry>>()

function scanRegistryForRuntime(runtime: object): Map<string, ActiveScanEntry> {
  let registry = activeScansByRuntime.get(runtime)
  if (!registry) {
    registry = new Map()
    activeScansByRuntime.set(runtime, registry)
  }
  return registry
}

function scopedScanKey(connectionId: string | undefined, scanId: string): string {
  return connectionId ? JSON.stringify([connectionId, scanId]) : scanId
}

function registerActiveScan(
  ctx: RpcContext,
  scanId: string
): { controller: AbortController; dispose: () => void } {
  const controller = new AbortController()
  const key = scopedScanKey(ctx.connectionId, scanId)
  const registry = scanRegistryForRuntime(ctx.runtime)
  const entry: ActiveScanEntry = { connectionId: ctx.connectionId, controller }
  registry.get(key)?.controller.abort()
  registry.set(key, entry)
  const onTransportAbort = (): void => controller.abort()
  ctx.signal?.addEventListener('abort', onTransportAbort, { once: true })
  if (ctx.signal?.aborted) {
    controller.abort()
  }
  return {
    controller,
    dispose: () => {
      ctx.signal?.removeEventListener('abort', onTransportAbort)
      if (registry.get(key) === entry) {
        registry.delete(key)
      }
    }
  }
}

/** Runs the same workspace storage analysis desktop IPC runs, over repos this host owns. */
export const WORKSPACE_SPACE_ANALYZE_METHOD = defineMethod({
  name: 'workspaceSpace.analyze',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: WorkspaceSpaceScanParams,
  handler: async (params, ctx): Promise<WorkspaceSpaceAnalyzeResult> => {
    const scanId = params.scanId ?? randomUUID()
    const { controller, dispose } = registerActiveScan(ctx, scanId)
    try {
      const analysis = await runSharedHostWorkspaceSpaceScan(ctx, controller.signal)
      return controller.signal.aborted ? { ok: false, cancelled: true } : { ok: true, analysis }
    } catch (error) {
      if (error instanceof WorkspaceSpaceScanCancelledError || controller.signal.aborted) {
        return { ok: false, cancelled: true }
      }
      throw error
    } finally {
      dispose()
    }
  }
})

/** Streams workspace storage scan progress ticks and final result; closing or cancelling aborts host work. */
export const WORKSPACE_SPACE_ANALYZE_STREAM_METHOD = defineStreamingMethod({
  name: 'workspaceSpace.analyzeStream',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: WorkspaceSpaceScanParams,
  handler: async (params, ctx, emit) => {
    const scanId = params.scanId ?? randomUUID()
    const { controller, dispose } = registerActiveScan(ctx, scanId)
    const frame = ctx.requestId ? `:${ctx.requestId}` : ''
    const stream = bindStructuredAgentSessionStream(
      ctx,
      `workspaceSpace.analyzeStream:${ctx.connectionId ?? 'local'}${frame}:${scanId}`,
      () => controller.abort()
    )
    if (stream.isClosed()) {
      dispose()
      return
    }
    let lastProgressSentAt = 0
    let pendingMeasurements: WorkspaceSpaceWorktreeMeasurement[] = []
    const sendProgress = (
      progress: WorkspaceSpaceScanProgress,
      options?: { immediate?: boolean }
    ): void => {
      if (stream.isClosed() || controller.signal.aborted) {
        return
      }
      if (progress.completedMeasurements?.length) {
        pendingMeasurements.push(...progress.completedMeasurements)
      }
      const now = Date.now()
      const isFirstProgress = lastProgressSentAt === 0
      const isTerminalProgress =
        options?.immediate === true ||
        progress.state !== 'running' ||
        (progress.totalWorktreeCount > 0 &&
          progress.scannedWorktreeCount >= progress.totalWorktreeCount)
      if (
        !isFirstProgress &&
        !isTerminalProgress &&
        now - lastProgressSentAt < PROGRESS_EMIT_INTERVAL_MS
      ) {
        return
      }
      lastProgressSentAt = now
      const completedMeasurements = pendingMeasurements
      pendingMeasurements = []
      const payload: WorkspaceSpaceAnalyzeStreamFrame = {
        kind: 'progress',
        progress: {
          ...progress,
          scanId,
          ...(completedMeasurements.length > 0 ? { completedMeasurements } : {})
        }
      }
      emit(payload)
    }
    try {
      const analysis = await runSharedHostWorkspaceSpaceScan(ctx, controller.signal, sendProgress)
      if (stream.isClosed()) {
        return
      }
      if (controller.signal.aborted) {
        emit({ kind: 'result', result: { ok: false, cancelled: true } })
        return
      }
      if (fitsWorkspaceSpaceSingleFrame(analysis)) {
        emit({ kind: 'result', result: { ok: true, analysis } })
        return
      }
      const analysisId = storePagedWorkspaceSpaceAnalysis(ctx.runtime, analysis, 'live')
      emit({ kind: 'result-ready', analysisId })
    } catch (error) {
      if (error instanceof WorkspaceSpaceScanCancelledError || controller.signal.aborted) {
        if (!stream.isClosed()) {
          emit({ kind: 'result', result: { ok: false, cancelled: true } })
        }
        return
      }
      throw error
    } finally {
      dispose()
      stream.close()
    }
  }
})

/** Aborts an in-flight workspace storage scan owned by the calling connection. */
export const WORKSPACE_SPACE_CANCEL_METHOD = defineMethod({
  name: 'workspaceSpace.cancel',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: WorkspaceSpaceScanParams,
  handler: (params, ctx): { cancelled: boolean } => {
    const registry = activeScansByRuntime.get(ctx.runtime)
    if (!registry || registry.size === 0) {
      return { cancelled: false }
    }
    if (params.scanId) {
      const entry = registry.get(scopedScanKey(ctx.connectionId, params.scanId))
      if (!entry || entry.controller.signal.aborted) {
        return { cancelled: false }
      }
      entry.controller.abort()
      return { cancelled: true }
    }
    let cancelled = false
    for (const entry of registry.values()) {
      if (entry.connectionId === ctx.connectionId && !entry.controller.signal.aborted) {
        entry.controller.abort()
        cancelled = true
      }
    }
    return { cancelled }
  }
})

/** Returns the host's last persisted workspace storage scan snapshot, scoped to host-owned repos. */
export const WORKSPACE_SPACE_CACHED_ANALYSIS_METHOD = defineMethod({
  name: 'workspaceSpace.getCachedAnalysis',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: null,
  handler: (_params, { runtime }): Promise<WorkspaceSpaceAnalysis | null> => {
    const snapshotDirectory = runtime.requireStore().getProfileStorageDirectory?.()
    return snapshotDirectory
      ? readHostOwnedWorkspaceSpaceAnalysisSnapshot(snapshotDirectory)
      : Promise.resolve(null)
  }
})

/** Returns one bounded page of a cached or completed large workspace storage analysis. */
export const WORKSPACE_SPACE_ANALYSIS_PAGE_METHOD = defineMethod({
  name: 'workspaceSpace.getAnalysisPage',
  permission: 'workspace',
  share: 'not-shared',
  callers: { phone: 'refused', teammate: 'refused' },
  params: WorkspaceSpaceAnalysisPageParams,
  handler: async (params, ctx): Promise<WorkspaceSpaceAnalysisPageResponse> => {
    if (params.analysisId) {
      return {
        empty: false,
        page: readPagedWorkspaceSpaceAnalysisPage(
          ctx.runtime,
          params.analysisId,
          params.repoOffset ?? 0,
          params.worktreeOffset ?? 0
        )
      }
    }
    const snapshotDirectory = ctx.runtime.requireStore().getProfileStorageDirectory?.()
    const analysis = snapshotDirectory
      ? await readHostOwnedWorkspaceSpaceAnalysisSnapshot(snapshotDirectory)
      : null
    if (!analysis) {
      return { empty: true }
    }
    const analysisId = randomUUID()
    const page = sliceWorkspaceSpaceAnalysisPage(analysis, {
      analysisId,
      repoOffset: params.repoOffset ?? 0,
      worktreeOffset: params.worktreeOffset ?? 0
    })
    if (!page.done) {
      storePagedWorkspaceSpaceAnalysis(ctx.runtime, analysis, 'cached', analysisId)
    }
    return { empty: false, page }
  }
})

export const WORKSPACE_SPACE_METHODS = [
  WORKSPACE_SPACE_ANALYZE_METHOD,
  WORKSPACE_SPACE_ANALYZE_STREAM_METHOD,
  WORKSPACE_SPACE_CANCEL_METHOD,
  WORKSPACE_SPACE_CACHED_ANALYSIS_METHOD,
  WORKSPACE_SPACE_ANALYSIS_PAGE_METHOD
] as const
