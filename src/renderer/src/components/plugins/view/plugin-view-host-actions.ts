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
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { runAsAutomaticWorkspaceOpen } from '@/lib/workspace/activation/automatic-workspace-open'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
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

/** A create may answer before its WSL row reaches this window. Waits on catalog changes only. */
export function waitForWslHostWorkspace(
  request: Extract<PluginViewRequest, { kind: 'wait-for-wsl-host-workspace' }>,
  signal?: AbortSignal
): Promise<PluginViewReply> {
  const { requestId, workspaceId, wslHosts, timeoutMs } = request
  const cancelled = () => fail(requestId, 'cancelled', 'The request was cancelled.')
  if (signal?.aborted) {
    return Promise.resolve(cancelled())
  }
  const read = () => resolvePluginHostWorkspace(workspaceId, wslHosts)
  const initial = read()
  if (!('code' in initial)) {
    return Promise.resolve({ requestId, ok: true })
  }
  if (initial.code !== 'workspace_not_found') {
    return Promise.resolve(fail(requestId, initial.code, initial.message))
  }
  return new Promise((resolve) => {
    let unsubscribe = () => {}
    let settled = false
    const finish = (reply: PluginViewReply) => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      unsubscribe()
      signal?.removeEventListener('abort', onAbort)
      resolve(reply)
    }
    const onAbort = () => finish(cancelled())
    const check = () => {
      const workspace = read()
      if (!('code' in workspace)) {
        finish({ requestId, ok: true })
      } else if (workspace.code !== 'workspace_not_found') {
        finish(fail(requestId, workspace.code, workspace.message))
      }
    }
    const timer = setTimeout(
      () => finish(fail(requestId, initial.code, initial.message)),
      timeoutMs
    )
    unsubscribe = subscribeAppStoreKeys(
      [
        'worktreesByRepo',
        'folderWorkspaces',
        'projectGroups',
        'wslMovedProjects',
        'runtimeEnvironments'
      ],
      check
    )
    signal?.addEventListener('abort', onAbort, { once: true })
    if (signal?.aborted) {
      onAbort()
      return
    }
    // Close the gap between the initial read and installing the subscription.
    check()
  })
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
