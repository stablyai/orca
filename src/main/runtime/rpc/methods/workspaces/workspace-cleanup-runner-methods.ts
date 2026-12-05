import {
  WorkspaceCleanupCodexHistoryDiskUsageParams,
  WorkspaceCleanupPreviewParams,
  WorkspaceCleanupReleaseCodexHistoryDiskUsageParams,
  WorkspaceCleanupReportUnsavedEditorsParams,
  WorkspaceCleanupRunNowParams
} from '../../../../../shared/rpc-contract/workspace-cleanup/workspace-cleanup-runner-params'
import { ensureWorkspaceCleanupRunner } from '../../../../workspaces/cleanup/workspace-cleanup-runner-registry'
import { reportClientUnsavedEditors } from '../../../../workspaces/cleanup/workspace-cleanup-client-unsaved-editors'
import type { CodexHistoryDiskUsageScope } from '../../../../../shared/workspace-cleanup/codex-history-disk-usage'
import {
  getCodexHistoryDiskUsage,
  getDeletedWorkspaceCodexHistoryDiskUsage,
  releaseCodexHistoryDiskUsage
} from '../../../../codex/history/disk-usage/codex-history-disk-usage'
import { defineMethod, type RpcContext } from '../../core'

// Ids come from clients, so one socket can't release another's read.
function codexHistoryConsumer(connectionId: string | undefined, consumerId: string): string {
  return connectionId ? JSON.stringify([connectionId, consumerId]) : consumerId
}

/** A window that reloads, crashes or disconnects never sends its release; its connection does. */
async function readCodexHistoryDiskUsage(
  consumerId: string | undefined,
  scope: CodexHistoryDiskUsageScope | undefined,
  { runtime, connectionId, signal }: RpcContext
): ReturnType<typeof getCodexHistoryDiskUsage> {
  const store = runtime.requireStore()
  const read = (consumer?: string): ReturnType<typeof getCodexHistoryDiskUsage> =>
    scope === 'deletedWorkspaces'
      ? getDeletedWorkspaceCodexHistoryDiskUsage(store, consumer)
      : getCodexHistoryDiskUsage(store.getSettings(), consumer)
  if (!consumerId) {
    return read()
  }
  const consumer = codexHistoryConsumer(connectionId, consumerId)
  let waiting = true
  const release = (): void => {
    if (waiting) {
      releaseCodexHistoryDiskUsage(consumer)
    }
  }
  const usage = read(consumer)
  const registration = runtime.registerOwnedSubscriptionCleanup(
    `codex-history-disk-usage:${consumer}`,
    release,
    connectionId
  )
  signal?.addEventListener('abort', release, { once: true })
  if (signal?.aborted) {
    release()
  }
  try {
    return await usage
  } finally {
    waiting = false
    signal?.removeEventListener('abort', release)
    registration.releaseIfCurrent()
  }
}

/** The cleanup runner of the host that owns the repos; clients merge hosts themselves. */
export const WORKSPACE_CLEANUP_RUNNER_METHODS = [
  defineMethod({
    name: 'workspaceCleanup.preview',
    permission: 'workspace',
    share: 'not-shared',
    params: WorkspaceCleanupPreviewParams,
    handler: async (params, { runtime }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).preview(params.rules)
  }),
  defineMethod({
    name: 'workspaceCleanup.runNow',
    permission: 'workspace',
    share: 'not-shared',
    params: WorkspaceCleanupRunNowParams,
    handler: async (params, { runtime }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).runNow(params.trigger ?? 'run-now')
  }),
  defineMethod({
    name: 'workspaceCleanup.report',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) => (await ensureWorkspaceCleanupRunner(runtime)).report()
  }),
  defineMethod({
    name: 'workspaceCleanup.codexHistoryDiskUsage',
    permission: 'workspace',
    share: 'not-shared',
    params: WorkspaceCleanupCodexHistoryDiskUsageParams,
    handler: (params, ctx) => readCodexHistoryDiskUsage(params.consumerId, params.scope, ctx)
  }),
  defineMethod({
    name: 'workspaceCleanup.releaseCodexHistoryDiskUsage',
    permission: 'workspace',
    share: 'not-shared',
    params: WorkspaceCleanupReleaseCodexHistoryDiskUsageParams,
    handler: (params, { connectionId }) => {
      releaseCodexHistoryDiskUsage(codexHistoryConsumer(connectionId, params.consumerId))
      return { released: true }
    }
  }),
  defineMethod({
    name: 'workspaceCleanup.reportUnsavedEditors',
    permission: 'workspace',
    share: 'not-shared',
    params: WorkspaceCleanupReportUnsavedEditorsParams,
    handler: (params, { runtime, connectionId, signal }) => {
      // Socket-scoped: without a live connection nothing would clear the report.
      if (!connectionId || signal?.aborted) {
        return { recorded: false }
      }
      reportClientUnsavedEditors(runtime, connectionId, params.reporterId ?? '', params.worktreeIds)
      return { recorded: true }
    }
  })
]
