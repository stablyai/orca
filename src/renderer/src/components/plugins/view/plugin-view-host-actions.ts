import type {
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import type { Worktree } from '../../../../../shared/worktree/types'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { canonicalWorktreeIdentity } from '../../../../../shared/worktree/identity'
import { dispatchAppCommand } from '@/lib/app-commands/app-command-dispatch'
import { openBotHome, readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/components/bots/workspaces/bot-workspace'
import { activateAndRevealFolderWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'

/** A plugin worker's `editor.open`, `editor.openDiff` and `commands.run`, run in this window. */

const fail = (requestId: string, code: string, message: string): PluginViewReply => ({
  requestId,
  ok: false,
  code,
  message
})

/** The workspace path and a relative one joined with the workspace's own separator. */
function workspaceFilePath(worktreePath: string, relativePath: string): string {
  const separator = worktreePath.includes('\\') && !worktreePath.includes('/') ? '\\' : '/'
  const parts = relativePath.split(/[\\/]/).filter((part) => part !== '' && part !== '.')
  return [worktreePath.replace(/[\\/]+$/, ''), ...parts].join(separator)
}

/** A path as tab identity spells it: `/`-separated, no empty or `.` segments. */
function toPosixPath(path: string): string {
  return path
    .split(/[\\/]/)
    .filter((part) => part !== '' && part !== '.')
    .join('/')
}

/** 配对服务端将自身标为 local，客户端用行所属环境和实例号标识同一工作树。 */
function findWorktreeByIdentityKey(
  rows: readonly Worktree[],
  identityKey: string
): Worktree | undefined {
  const exact = rows.find((row) => row.identity?.key === identityKey)
  if (exact) {
    return exact
  }
  return rows.find((row) => {
    const environmentId = row.runtimeOwnerEnvironmentId?.trim()
    const instanceId = row.identity?.instanceId
    return Boolean(
      environmentId &&
      instanceId &&
      canonicalWorktreeIdentity({
        worktreeId: row.id,
        executionHostId: toRuntimeExecutionHostId(environmentId),
        instanceId
      }) === identityKey
    )
  })
}

/** A `workspace.list` id (a worktree id, its host-naming `identity:` key, or a folder key) as
 *  this window's workspace id and folder path. */
function resolveWorkspace(workspaceId: string): { id: string; root: string } | null {
  const state = useAppStore.getState()
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const folder = selectFolderWorkspaces(state)?.find(
      (entry) => entry.id === scope.folderWorkspaceId
    )
    return folder ? { id: workspaceId, root: folder.folderPath } : null
  }
  const worktrees = selectWorktreesByRepo(state)
  const identity = workspaceId.startsWith('identity:') ? workspaceId.slice(9) : null
  const worktree = identity
    ? findWorktreeByIdentityKey(Object.values(worktrees).flat(), identity)
    : getIndexedWorktreeMap(worktrees).get(workspaceId)
  return worktree ? { id: worktree.id, root: worktree.path } : null
}

export async function pluginEditorOpened(worktreeId: string, fileId: string): Promise<boolean> {
  await new Promise<void>((resolve) => afterPendingEntityTabs(worktreeId, fileId, resolve))
  const tabs = useAppStore.getState().unifiedTabsByWorktree[worktreeId]
  return tabs?.some((tab) => tab.entityId === fileId) ?? false
}

export async function openWorkspaceFile(
  request: Extract<PluginViewRequest, { kind: 'open-file' }>
): Promise<PluginViewReply> {
  const { requestId, worktreeId, relativePath } = request
  const workspace = resolveWorkspace(worktreeId)
  if (!workspace) {
    return fail(requestId, 'workspace_not_found', `This window does not list ${worktreeId}.`)
  }
  const filePath = workspaceFilePath(workspace.root, relativePath)
  const fileId = await useAppStore.getState().openFile(
    {
      filePath,
      relativePath: toPosixPath(relativePath),
      worktreeId: workspace.id,
      language: detectLanguage(filePath),
      mode: 'edit'
    },
    { preview: false }
  )
  return fileId && (await pluginEditorOpened(workspace.id, fileId))
    ? { requestId, ok: true }
    : fail(requestId, 'editor_unavailable', 'The editor did not open.')
}

// Why the tab identity is workspace-relative even inside a repository: the same relative path in
// two repositories of one workspace must open two tabs.
export function openWorkspaceDiff(
  request: Extract<PluginViewRequest, { kind: 'open-diff' }>
): PluginViewReply {
  const { requestId, workspaceId, repo, path, source } = request
  const workspace = resolveWorkspace(workspaceId)
  if (!workspace) {
    return fail(requestId, 'workspace_not_found', `This window does not list ${workspaceId}.`)
  }
  // The repository directory prefixes the path a nested file is known by in this workspace.
  const relativePath = toPosixPath(repo === '' ? path : `${repo}/${path}`)
  const filePath = workspaceFilePath(workspace.root, relativePath)
  const state = useAppStore.getState()
  // Why the repository travels with the open: a nested repository's diff reads that repository,
  // and the commit tab's identity must not collide with the root repository's same file.
  const options = {
    repoPath: repo || undefined,
    ...(source.kind === 'worktree' && source.oldPath ? { oldPath: source.oldPath } : {})
  }
  if (source.kind === 'worktree') {
    state.openDiff(
      workspace.id,
      filePath,
      relativePath,
      detectLanguage(filePath),
      source.staged,
      options
    )
    return { requestId, ok: true }
  }
  state.openCommitDiff(
    workspace.id,
    workspace.root,
    {
      path,
      status: source.entry.status,
      oldPath: source.entry.oldPath
    },
    source.compare,
    detectLanguage(filePath),
    options
  )
  return { requestId, ok: true }
}

/** `workspace.open` of a folder workspace: the runtime activates Git worktrees only. */
export function openFolderWorkspace(
  request: Extract<PluginViewRequest, { kind: 'open-folder-workspace' }>
): PluginViewReply {
  const { requestId, folderWorkspaceId } = request
  const state = useAppStore.getState()
  if (!selectFolderWorkspaces(state)?.some((folder) => folder.id === folderWorkspaceId)) {
    return fail(requestId, 'workspace_not_found', `This window does not list that folder.`)
  }
  // A bot's Home opens as the bot's page, whose Home chat is its surface, never a seeded terminal.
  const bot = readBotsEnabled()
    ? findBotByWorkspace(readBots(), folderWorkspaceKey(folderWorkspaceId))
    : null
  if (bot) {
    return openBotHome(bot)
      ? { requestId, ok: true }
      : fail(requestId, 'action_failed', `Orca cannot open that agent's Home.`)
  }
  // Why: the sidebar's entry point, so the folder joins back/forward history like a click does.
  const outcome = activateAndRevealFolderWorkspaceWithOutcome(folderWorkspaceId)
  if ('refused' in outcome) {
    return outcome.refused.reason === 'path-blocked'
      ? fail(requestId, 'action_failed', `Orca cannot open that folder's path.`)
      : fail(requestId, 'workspace_not_found', `This window does not list that folder.`)
  }
  return { requestId, ok: true }
}

// Rule: the raw built-in handler, never a wrapper that runs a plugin's replacement first, or a
// replacement that calls commands.run for Orca's own version would call itself.
export function runBuiltInAction(
  request: Extract<PluginViewRequest, { kind: 'run-action' }>
): PluginViewReply {
  return dispatchAppCommand(request.action, 'plugin-host')
    ? { requestId: request.requestId, ok: true }
    : fail(request.requestId, 'action_unavailable', `${request.action} cannot run in this view.`)
}
