import type {
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { dispatchAppCommand } from '@/lib/app-commands/app-command-dispatch'
import { openBotHome, readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import {
  activateAndRevealFolderWorkspaceWithOutcome,
  activateAndRevealWorktree
} from '@/lib/workspace/activation/worktree-activation'
import { useAppStore } from '@/store'
import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import { findIndexedWorktreeOwnerForHost } from '@/lib/workspace/ownership/worktree-runtime-owner-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { resolvePluginHostWorkspace, type PluginHostWorkspace } from './plugin-view-host-workspace'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'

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

/** A plugin's open on another server is not the user's own act, so it never wakes that server. */
function openOnServer<T>(serverHostId: ExecutionHostId | undefined, open: () => T): T {
  return serverHostId ? runAsAutomaticWorkspaceOpen(open) : open()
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
  const workspace = resolvePluginHostWorkspace(worktreeId, request.wslHosts)
  if ('code' in workspace) {
    return fail(requestId, workspace.code, workspace.message)
  }
  const { serverHostId } = workspace
  const filePath = workspaceFilePath(workspace.root, relativePath)
  const fileId = await openOnServer(serverHostId, () =>
    useAppStore.getState().openFile(
      {
        filePath,
        relativePath: relativePath.split(/[\\/]/).filter(Boolean).join('/'),
        worktreeId: workspace.id,
        language: detectLanguage(filePath),
        mode: 'edit'
      },
      { preview: false, ...(serverHostId ? { executionHostId: serverHostId } : {}) }
    )
  )
  return fileId && (await pluginEditorOpened(workspace.id, fileId))
    ? { requestId, ok: true }
    : fail(requestId, 'editor_unavailable', 'The editor did not open.')
}

/** `workspace.open` of a folder workspace: the runtime activates Git worktrees only. */
export function openFolderWorkspace(
  request: Extract<PluginViewRequest, { kind: 'open-folder-workspace' }>
): PluginViewReply {
  const { requestId, folderWorkspaceId } = request
  const workspace = resolvePluginHostWorkspace(
    folderWorkspaceKey(folderWorkspaceId),
    request.wslHosts
  )
  if ('code' in workspace) {
    return fail(requestId, workspace.code, workspace.message)
  }
  return showFolderWorkspace(requestId, folderWorkspaceId, workspace)
}

function showFolderWorkspace(
  requestId: string,
  folderWorkspaceId: string,
  { hostId, serverHostId }: PluginHostWorkspace
): PluginViewReply {
  // A bot's Home opens as the bot's page, whose Home chat is its surface, never a seeded terminal.
  const bot = readBotsEnabled()
    ? findBotByWorkspace(readBots(), folderWorkspaceKey(folderWorkspaceId), hostId)
    : null
  if (bot) {
    return openOnServer(serverHostId, () => openBotHome(bot))
      ? { requestId, ok: true }
      : fail(requestId, 'action_failed', `Orca cannot open that agent's Home.`)
  }
  // Why: the sidebar's entry point, so the folder joins back/forward history like a click does.
  const outcome = openOnServer(serverHostId, () =>
    activateAndRevealFolderWorkspaceWithOutcome(
      folderWorkspaceId,
      serverHostId ? { executionHostId: serverHostId } : undefined
    )
  )
  if ('refused' in outcome) {
    return outcome.refused.reason === 'path-blocked'
      ? fail(requestId, 'action_failed', `Orca cannot open that folder's path.`)
      : fail(requestId, 'workspace_not_found', `This window does not list that folder.`)
  }
  if (serverHostId) {
    useAppStore.getState().leaveStartPage()
  }
  return { requestId, ok: true }
}

/** `workspace.open` of a WSL host's workspace, which the runtime does not list. */
export function openWslHostWorkspace(
  request: Extract<PluginViewRequest, { kind: 'open-wsl-host-workspace' }>
): PluginViewReply {
  const { requestId, workspaceId } = request
  const workspace = resolvePluginHostWorkspace(workspaceId, request.wslHosts)
  if ('code' in workspace) {
    return fail(requestId, workspace.code, workspace.message)
  }
  return showServerWorkspace(requestId, workspace)
}

/** A server's SSH rows keep their own SSH host and name the server as their owner. */
export function openRuntimeWorktree(
  request: Extract<PluginViewRequest, { kind: 'open-runtime-worktree' }>
): PluginViewReply {
  const { requestId, worktreeId, executionHostId } = request
  const state = useAppStore.getState()
  const scope = parseWorkspaceKey(worktreeId)
  const missing = () => fail(requestId, 'workspace_not_found', 'no workspace has this id')
  if (scope?.type === 'folder') {
    const folder = selectFolderWorkspaces(state)?.find(
      (entry) => entry.id === scope.folderWorkspaceId && entry.executionHostId === executionHostId
    )
    return folder
      ? showFolderWorkspace(requestId, scope.folderWorkspaceId, {
          id: worktreeId,
          root: folder.folderPath,
          hostId: executionHostId,
          serverHostId: executionHostId
        })
      : missing()
  }
  const owner = findIndexedWorktreeOwnerForHost(
    selectWorktreesByRepo(state),
    worktreeId,
    executionHostId
  )
  if (!owner) {
    return missing()
  }
  const hostId = owner.hostId ?? executionHostId
  return showServerWorkspace(requestId, {
    id: worktreeId,
    root: owner.path,
    hostId,
    serverHostId: hostId
  })
}

function showServerWorkspace(requestId: string, workspace: PluginHostWorkspace): PluginViewReply {
  const { id, serverHostId } = workspace
  const scope = parseWorkspaceKey(id)
  if (scope?.type === 'folder') {
    return showFolderWorkspace(requestId, scope.folderWorkspaceId, workspace)
  }
  const activated = openOnServer(serverHostId, () =>
    activateAndRevealWorktree(id, {
      showWorkspaceList: true,
      revealInSidebar: false,
      ...(serverHostId ? { executionHostId: serverHostId } : {})
    })
  )
  if (activated === false) {
    return fail(requestId, 'action_failed', 'Orca cannot open that workspace.')
  }
  useAppStore.getState().leaveStartPage()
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
