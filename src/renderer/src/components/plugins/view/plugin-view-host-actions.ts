import type {
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { dispatchAppCommand } from '@/lib/app-commands/app-command-dispatch'
import { openBotHome, readBots, readBotsEnabled } from '@/lib/bot-catalog'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { activateAndRevealFolderWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { requestScrollToCurrentWorkspaceReveal } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { useAppStore } from '@/store'
import { afterPendingEntityTabs } from '@/runtime/workspace-layout/intents/layout-owner-pending-tabs'
import { getIndexedWorktreeMap } from '@/store/slices/worktrees/listing/worktree-catalog-index'
import {
  selectFolderWorkspaces,
  selectWorktreesByRepo
} from '@/store/workspaces/catalog/workspace-record-fields'
import { getFolderWorkspaceHostId } from '../../../../../shared/folder-workspaces/folder-workspace-host-id'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'
import { openBotItemFromPlugin as openBotItemRequest } from './plugin-view-bot-item-open'

/** A plugin worker's desktop-window actions (`editor.open`, `commands.run`, `workspace.open`, `botItem.open`), run in this window. */

type PluginViewFailure = Extract<PluginViewReply, { ok: false }>

const fail = (requestId: string, code: string, message: string): PluginViewFailure => ({
  requestId,
  ok: false,
  code,
  message
})

/** Opens the left sidebar if closed, switches to the workspaces body, and reveals `target`.
 *  When the list was unmounted (closed or showing Activity) or `target` is not active yet,
 *  queues `pendingRevealWorktree` so both Projects and lazy-loaded Bots pick it up after mount. */
function revealWorkspaceTargetInSidebar(target?: { id: string; hostId?: ExecutionHostId }): void {
  const store = useAppStore.getState()
  const wasOpen = store.sidebarOpen
  const wasAgents = store.sidebarBody === 'agents'
  if (wasAgents) {
    store.setSidebarBody('workspaces')
  }
  if (!wasOpen) {
    store.setSidebarOpen(true)
  }
  if (wasOpen && !wasAgents && (!target || store.activeWorktreeId === target.id)) {
    requestScrollToCurrentWorkspaceReveal()
    return
  }
  if (target) {
    useAppStore.getState().revealWorktreeInSidebar(target.id, {
      behavior: 'smooth',
      highlight: true,
      ...(target.hostId ? { executionHostId: target.hostId } : {})
    })
    return
  }
  requestScrollToCurrentWorkspaceReveal()
}

/** The workspace path and a relative one joined with the workspace's own separator. */
function workspaceFilePath(worktreePath: string, relativePath: string): string {
  const separator = worktreePath.includes('\\') && !worktreePath.includes('/') ? '\\' : '/'
  const parts = relativePath.split(/[\\/]/).filter((part) => part !== '' && part !== '.')
  return [worktreePath.replace(/[\\/]+$/, ''), ...parts].join(separator)
}

/** A `workspace.list` id (a worktree id, its host-naming `identity:` key, or a folder key) as
 *  this window's workspace id, folder path, and execution host id. */
function resolveWorkspace(
  workspaceId: string
): { id: string; root: string; hostId?: ExecutionHostId } | null {
  const state = useAppStore.getState()
  const scope = parseWorkspaceKey(workspaceId)
  if (scope?.type === 'folder') {
    const folder = selectFolderWorkspaces(state)?.find(
      (entry) => entry.id === scope.folderWorkspaceId
    )
    if (!folder) {
      return null
    }
    const hostId = getFolderWorkspaceHostId(folder, state.projectGroups)
    return {
      id: workspaceId,
      root: folder.folderPath,
      ...(hostId ? { hostId } : {})
    }
  }
  const worktrees = selectWorktreesByRepo(state)
  const identity = workspaceId.startsWith('identity:') ? workspaceId.slice(9) : null
  const worktree = identity
    ? Object.values(worktrees)
        .flat()
        .find((entry) => entry.identity?.key === identity)
    : getIndexedWorktreeMap(worktrees).get(workspaceId)
  return worktree
    ? {
        id: worktree.id,
        root: worktree.path,
        ...(worktree.hostId ? { hostId: worktree.hostId } : {})
      }
    : null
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
      relativePath: relativePath.split(/[\\/]/).filter(Boolean).join('/'),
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

/** `workspace.open` of a folder workspace: the runtime activates Git worktrees only. */
export function openFolderWorkspace(
  request: Extract<PluginViewRequest, { kind: 'open-folder-workspace' }>
): PluginViewReply {
  const { requestId, folderWorkspaceId, revealInSidebar } = request
  const state = useAppStore.getState()
  const folder = selectFolderWorkspaces(state)?.find((entry) => entry.id === folderWorkspaceId)
  if (!folder) {
    return fail(requestId, 'workspace_not_found', `This window does not list that folder.`)
  }
  const workspaceKey = folderWorkspaceKey(folderWorkspaceId)
  // A bot's Home opens as the bot's page, whose Home chat is its surface, never a seeded terminal.
  const bot = readBotsEnabled() ? findBotByWorkspace(readBots(), workspaceKey) : null
  if (bot) {
    if (!openBotHome(bot)) {
      return fail(requestId, 'action_failed', `Orca cannot open that agent's Home.`)
    }
    if (revealInSidebar === true) {
      revealWorkspaceTargetInSidebar({ id: workspaceKey, hostId: bot.hostId })
    }
    return { requestId, ok: true }
  }
  // Why: the sidebar's entry point, so the folder joins back/forward history like a click does.
  const outcome = activateAndRevealFolderWorkspaceWithOutcome(
    folderWorkspaceId,
    revealInSidebar === false ? { revealInSidebar: false } : undefined
  )
  if ('refused' in outcome) {
    return outcome.refused.reason === 'path-blocked'
      ? fail(requestId, 'action_failed', `Orca cannot open that folder's path.`)
      : fail(requestId, 'workspace_not_found', `This window does not list that folder.`)
  }
  if (revealInSidebar === true) {
    const hostId = getFolderWorkspaceHostId(folder, state.projectGroups)
    revealWorkspaceTargetInSidebar({ id: workspaceKey, ...(hostId ? { hostId } : {}) })
  }
  return { requestId, ok: true }
}

/** Reveals the named (or active) workspace in the left sidebar (`workspace.open` / `terminal.focus` with `revealInSidebar: true`). */
export function revealWorkspaceInSidebar(
  request: Extract<PluginViewRequest, { kind: 'reveal-sidebar' }>
): PluginViewReply {
  if (request.workspaceId !== undefined) {
    const resolved = resolveWorkspace(request.workspaceId)
    if (!resolved) {
      return fail(
        request.requestId,
        'workspace_not_found',
        `This window does not list ${request.workspaceId}.`
      )
    }
    revealWorkspaceTargetInSidebar({
      id: resolved.id,
      ...(resolved.hostId ? { hostId: resolved.hostId } : {})
    })
    return { requestId: request.requestId, ok: true }
  }
  revealWorkspaceTargetInSidebar()
  return { requestId: request.requestId, ok: true }
}

/** `botItem.open`: opens a bot's Home and jumps straight to one of its tracked items in the Items panel. */
export function openBotItemFromPlugin(
  request: Extract<PluginViewRequest, { kind: 'open-bot-item' }>,
  signal?: AbortSignal
): Promise<PluginViewReply> {
  return openBotItemRequest(request, revealWorkspaceTargetInSidebar, signal)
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
