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
import { projectScopeOf } from '../../callers/rpc-caller-scope'
import { getRepoIdFromWorktreeId } from '../../../../../shared/worktree/id'
import { sharedRepoId } from '../../dispatch/project-scoped-call-admission'
import type { OrcaRuntimeService } from '../../../orca-runtime'

/** A limited pairing protects only checkouts of its shared projects on this host. */
function isSharedLocalWorktreeId(
  runtime: OrcaRuntimeService,
  sharedRepoIds: ReadonlySet<string>,
  worktreeId: string
): boolean {
  const repoId = getRepoIdFromWorktreeId(worktreeId)
  return repoId !== worktreeId && sharedRepoId(runtime, sharedRepoIds, repoId) !== null
}

// Ids come from clients, so one socket can't release another's read.
function codexHistoryConsumer(connectionId: string | undefined, consumerId: string): string {
  return connectionId ? JSON.stringify([connectionId, consumerId]) : consumerId
}

/** A window that reloads, crashes or disconnects never sends its release; its connection does. */
async function readCodexHistoryDiskUsage(
  consumerId: string | undefined,
  { runtime, connectionId, signal }: RpcContext
): ReturnType<typeof getCodexHistoryDiskUsage> {
  const settings = runtime.requireStore().getSettings()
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
      (await ensureWorkspaceCleanupRunner(runtime)).preview(params.rules, params.repoOverride)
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
    name: 'workspaceCleanup.applyRules',
    permission: 'settings-write',
    share: 'not-shared',
    params: WorkspaceCleanupApplyRulesParams,
    handler: async (params, { runtime }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).applyRules(params)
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
    handler: (params, ctx) => readCodexHistoryDiskUsage(params.consumerId, ctx)
  }),
  defineMethod({
    name: 'workspaceCleanup.orcaChatHistoryDiskUsage',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: () => readOrcaChatHistoryDiskUsage(getProfileUserDataPath())
  }),
  defineMethod({
    name: 'workspaceCleanup.oldOrcaChats',
    permission: 'workspace',
    share: 'not-shared',
    params: null,
    handler: async (_params, { runtime }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).oldOrcaChats.preview()
  }),
  defineMethod({
    name: 'workspaceCleanup.deleteOldOrcaChats',
    permission: 'workspace',
    share: 'not-shared',
    params: WorkspaceCleanupDeleteOldOrcaChatsParams,
    handler: async ({ previewId, replyBy }, { runtime }) =>
      (await ensureWorkspaceCleanupRunner(runtime)).oldOrcaChats.delete(previewId, replyBy)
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
    handler: (params, { runtime, connectionId, signal, callerScope }) => {
      // Socket-scoped: without a live connection nothing would clear the report.
      if (!connectionId || signal?.aborted) {
        return { recorded: false }
      }
      const projects = projectScopeOf(callerScope)
      const shared = projects ? new Set(projects.repoIds) : null
      const worktreeIds = shared
        ? params.worktreeIds.filter((id) => isSharedLocalWorktreeId(runtime, shared, id))
        : params.worktreeIds
      reportClientUnsavedEditors(runtime, connectionId, params.reporterId ?? '', worktreeIds)
      return { recorded: true }
    }
  })
]
