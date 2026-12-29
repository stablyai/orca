import {
  WorkspaceCleanupApplyRulesParams,
  WorkspaceCleanupCodexHistoryDiskUsageParams,
  WorkspaceCleanupDeleteOldOrcaChatsParams,
  WorkspaceCleanupPreviewParams,
  WorkspaceCleanupReleaseCodexHistoryDiskUsageParams,
  WorkspaceCleanupReportUnsavedEditorsParams,
  WorkspaceCleanupRunNowParams
} from '../../../../../shared/rpc-contract/workspace-cleanup/workspace-cleanup-runner-params'
import { ensureWorkspaceCleanupRunner } from '../../../../workspaces/cleanup/workspace-cleanup-runner-registry'
import { reportClientUnsavedEditors } from '../../../../workspaces/cleanup/workspace-cleanup-client-unsaved-editors'
import {
  getCodexHistoryDiskUsage,
  releaseCodexHistoryDiskUsage
} from '../../../../codex/history/disk-usage/codex-history-disk-usage'
import { getProfileUserDataPath } from '../../../../orca-profiles/profile-storage-paths'
import { readOrcaChatHistoryDiskUsage } from '../../../../workspaces/cleanup/chat-history/orca-chat-history-disk-usage'
import { defineMethod, type RpcContext } from '../../core'

// Ids come from clients, so one socket can't release another's read.
function codexHistoryConsumer(connectionId: string | undefined, consumerId: string): string {
  return connectionId ? JSON.stringify([connectionId, consumerId]) : consumerId
}

/** A window that reloads, crashes or disconnects never sends its release; its connection does. */
async function readCodexHistoryDiskUsage(
  consumerId: string | undefined,
  { runtime, connectionId, signal }: RpcContext
): ReturnType<typeof getCodexHistoryDiskUsage> {
  const settings = runtime.parts.host.requireStore().getSettings()
  if (!consumerId) {
    return getCodexHistoryDiskUsage(settings)
  }
  const consumer = codexHistoryConsumer(connectionId, consumerId)
  let waiting = true
  const release = (): void => {
    if (waiting) {
      releaseCodexHistoryDiskUsage(consumer)
    }
  }
  const usage = getCodexHistoryDiskUsage(settings, consumer)
  const registration = runtime.parts.events.subscriptions.registerOwned(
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
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkspaceCleanupPreviewParams,
    handler: async (params, { runtime }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).preview(
        params.rules,
        params.repoOverride,
        params.explain
      )
  }),
  defineMethod({
    name: 'workspaceCleanup.runNow',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkspaceCleanupRunNowParams,
    handler: async (params, { runtime }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).runNow(params.trigger ?? 'run-now')
  }),
  defineMethod({
    name: 'workspaceCleanup.applyRules',
    permission: 'settings-write',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkspaceCleanupApplyRulesParams,
    handler: async (params, { runtime }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).applyRules(params)
  }),
  defineMethod({
    name: 'workspaceCleanup.report',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) => (await ensureWorkspaceCleanupRunner(runtime)).report()
  }),
  defineMethod({
    name: 'workspaceCleanup.codexHistoryDiskUsage',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkspaceCleanupCodexHistoryDiskUsageParams,
    handler: (params, ctx) => readCodexHistoryDiskUsage(params.consumerId, ctx)
  }),
  defineMethod({
    name: 'workspaceCleanup.orcaChatHistoryDiskUsage',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: () => readOrcaChatHistoryDiskUsage(getProfileUserDataPath())
  }),
  defineMethod({
    name: 'workspaceCleanup.oldOrcaChats',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: null,
    handler: async (_params, { runtime }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).oldOrcaChats.preview()
  }),
  defineMethod({
    name: 'workspaceCleanup.deleteOldOrcaChats',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
    params: WorkspaceCleanupDeleteOldOrcaChatsParams,
    handler: async ({ previewId, replyBy }, { runtime }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).oldOrcaChats.delete(previewId, replyBy)
  }),
  defineMethod({
    name: 'workspaceCleanup.releaseCodexHistoryDiskUsage',
    permission: 'workspace',
    share: 'not-shared',
    callers: { phone: 'refused', teammate: 'refused' },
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
    callers: { phone: 'refused', teammate: 'refused' },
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
