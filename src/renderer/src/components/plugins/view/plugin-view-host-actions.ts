import {
  PLUGIN_VIEW_OWNED_ELSEWHERE_CODE,
  PLUGIN_VIEW_NOT_LOCAL_CODE,
  type PluginViewReply,
  type PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import {
  getWorktreeExecutionHostId,
  LOCAL_EXECUTION_HOST_ID,
  type ExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { getFolderWorkspaceWorktreeHostId } from '../../../../../shared/folder-workspaces/folder-workspace-worktree'
import { dispatchAppCommand } from '@/lib/app-commands/app-command-dispatch'
import { openBotHome, readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import {
  activateAndRevealFolderWorkspaceWithOutcome,
  activateAndRevealWorkspaceWithOutcome
} from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'

/** A plugin worker's `editor.open` and `commands.run`, run in this window. */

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

/** A `workspace.list` id (a worktree id, its host-naming `identity:` key, or a folder key) as
 *  this window's workspace id, folder path and the host that runs it. */
function resolveWorkspace(
  workspaceId: string
): { id: string; root: string; hostId: ExecutionHostId } | null {
  const state = useAppStore.getState()
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const folder = selectFolderWorkspaces(state)?.find(
      (entry) => entry.id === scope.folderWorkspaceId
    )
    return folder
      ? {
          id: workspaceId,
          root: folder.folderPath,
          hostId: getFolderWorkspaceWorktreeHostId(folder)
        }
      : null
  }
  const worktrees = selectWorktreesByRepo(state)
  const identity = workspaceId.startsWith('identity:') ? workspaceId.slice(9) : null
  const worktree = identity
    ? Object.values(worktrees)
        .flat()
        .find((entry) => entry.identity?.key === identity)
    : getIndexedWorktreeMap(worktrees).get(workspaceId)
  if (!worktree) {
    return null
  }
  const repo = worktree.repoId ? state.repos?.find((row) => row.id === worktree.repoId) : undefined
  return {
    id: worktree.id,
    root: worktree.path,
    hostId: getWorktreeExecutionHostId(worktree, repo)
  }
}

export function openWorkspaceFile(
  request: Extract<PluginViewRequest, { kind: 'open-file' }>
): PluginViewReply {
  const { requestId, worktreeId, relativePath } = request
  const workspace = resolveWorkspace(worktreeId)
  if (!workspace) {
    return fail(requestId, 'workspace_not_found', `This window does not list ${worktreeId}.`)
  }
  const filePath = workspaceFilePath(workspace.root, relativePath)
  useAppStore.getState().openFile(
    {
      filePath,
      relativePath: relativePath.split(/[\\/]/).filter(Boolean).join('/'),
      worktreeId: workspace.id,
      language: detectLanguage(filePath),
      mode: 'edit'
    },
    { preview: false }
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

/**
 * `workspace.open` of a Git workspace this machine runs. A workspace of another host is the
 * runtime's to navigate, so the caller falls back to `worktree.activate` for it.
 */
export function openLocalWorkspace(
  request: Extract<PluginViewRequest, { kind: 'open-workspace' }>
): PluginViewReply {
  const { requestId, workspaceId } = request
  const workspace = resolveWorkspace(workspaceId)
  if (!workspace) {
    return fail(requestId, 'workspace_not_found', `This window does not list ${workspaceId}.`)
  }
  if (workspace.hostId !== LOCAL_EXECUTION_HOST_ID) {
    return fail(requestId, PLUGIN_VIEW_NOT_LOCAL_CODE, `Another host runs ${workspaceId}.`)
  }
  // Why: the sidebar's entry point, so the workspace joins back/forward history like a click does.
  const outcome = activateAndRevealWorkspaceWithOutcome(workspace.id, {
    executionHostId: LOCAL_EXECUTION_HOST_ID
  })
  if ('refused' in outcome) {
    // The owner window was asked to select it already; reporting absence would fail a real show.
    if (outcome.refused.reason === 'owned-by-other-window') {
      return fail(
        requestId,
        PLUGIN_VIEW_OWNED_ELSEWHERE_CODE,
        `Another Orca window holds ${workspaceId}; show it from that window.`
      )
    }
    return outcome.refused.reason === 'path-blocked'
      ? fail(requestId, 'action_failed', `Orca cannot open that workspace's path.`)
      : fail(requestId, 'workspace_not_found', `This window does not list ${workspaceId}.`)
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
