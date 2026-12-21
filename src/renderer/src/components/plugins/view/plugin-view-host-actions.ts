import type {
  PluginViewReply,
  PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import type { Bot } from '../../../../../shared/bot-types'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { detectLanguage } from '../../../../../shared/editor-language/editor-language-detect'
import { dispatchAppCommand } from '@/lib/app-commands/app-command-dispatch'
import { openBotHome, readBots, readBotsEnabled, refreshBots } from '@/lib/bot-catalog'
import { botTarget } from '@/lib/bot-hosts'
import { findBotByWorkspace } from '@/components/bots/bot-workspace'
import { openBotItemNumber, openBotItemUid } from '@/components/bots/items/bot-item-open'
import { activateAndRevealFolderWorkspaceWithOutcome } from '@/lib/workspace/activation/worktree-activation'
import { requestScrollToCurrentWorkspaceReveal } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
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

/** A plugin worker's desktop-window actions (`editor.open`, `commands.run`, `workspace.open`, `botItem.open`), run in this window. */

type PluginViewFailure = Extract<PluginViewReply, { ok: false }>

const fail = (requestId: string, code: string, message: string): PluginViewFailure => ({
  requestId,
  ok: false,
  code,
  message
})

/** Opens the left sidebar if closed, switches to the workspaces body, and fires the crosshair reveal. */
function revealCurrentWorkspaceInSidebar(): void {
  const store = useAppStore.getState()
  if (!store.sidebarOpen) {
    store.setSidebarOpen(true)
  }
  if (store.sidebarBody === 'agents') {
    store.setSidebarBody('workspaces')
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
  if (!selectFolderWorkspaces(state)?.some((folder) => folder.id === folderWorkspaceId)) {
    return fail(requestId, 'workspace_not_found', `This window does not list that folder.`)
  }
  // A bot's Home opens as the bot's page, whose Home chat is its surface, never a seeded terminal.
  const bot = readBotsEnabled()
    ? findBotByWorkspace(readBots(), folderWorkspaceKey(folderWorkspaceId))
    : null
  if (bot) {
    if (!openBotHome(bot)) {
      return fail(requestId, 'action_failed', `Orca cannot open that agent's Home.`)
    }
    if (revealInSidebar === true) {
      revealCurrentWorkspaceInSidebar()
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
    revealCurrentWorkspaceInSidebar()
  }
  return { requestId, ok: true }
}

/** Reveals the active or named workspace in the left sidebar (`workspace.open` / `terminal.focus` with `revealInSidebar: true`). */
export function revealWorkspaceInSidebar(
  request: Extract<PluginViewRequest, { kind: 'reveal-sidebar' }>
): PluginViewReply {
  const store = useAppStore.getState()
  const resolved = request.workspaceId ? resolveWorkspace(request.workspaceId) : null
  if (!store.sidebarOpen) {
    store.setSidebarOpen(true)
  }
  if (store.sidebarBody === 'agents') {
    store.setSidebarBody('workspaces')
  }
  if (!resolved || store.activeWorktreeId === resolved.id) {
    requestScrollToCurrentWorkspaceReveal()
  } else {
    store.revealWorktreeInSidebar(resolved.id, {
      behavior: 'smooth',
      highlight: true,
      ...(resolved.hostId ? { executionHostId: resolved.hostId } : {})
    })
  }
  return { requestId: request.requestId, ok: true }
}

/** `botItem.open`: opens a bot's Home and jumps straight to one of its tracked items in the Items panel. */
export async function openBotItemFromPlugin(
  request: Extract<PluginViewRequest, { kind: 'open-bot-item' }>
): Promise<PluginViewReply> {
  const { requestId, workspaceId, botId, hostId, itemNumber, itemUid, revealInSidebar } = request
  if (!readBotsEnabled()) {
    return fail(requestId, 'action_unavailable', 'Bots are turned off in Orca.')
  }
  const resolveTargetBot = (): { bot: Bot } | { error: PluginViewFailure } => {
    const bots = readBots()
    let matches: Bot[]
    if (workspaceId !== undefined) {
      const scope = parseWorkspaceKey(workspaceId)
      if (scope?.type !== 'folder') {
        return {
          error: fail(requestId, 'bot_not_found', `No bot owns workspace ${workspaceId}.`)
        }
      }
      matches = bots.filter(
        (entry) =>
          entry.folderWorkspaceId === scope.folderWorkspaceId &&
          (hostId === undefined || entry.hostId === hostId) &&
          (botId === undefined || entry.id === botId)
      )
    } else {
      matches = bots.filter(
        (entry) => entry.id === botId && (hostId === undefined || entry.hostId === hostId)
      )
    }
    if (matches.length > 1) {
      return {
        error: fail(
          requestId,
          'bot_ambiguous',
          'Multiple hosts have a bot with this id; pass hostId to disambiguate.'
        )
      }
    }
    const bot = matches[0]
    return bot
      ? { bot }
      : { error: fail(requestId, 'bot_not_found', 'No bot matches the given id.') }
  }
  let resolved = resolveTargetBot()
  if ('error' in resolved && resolved.error.code === 'bot_not_found') {
    await refreshBots()
    resolved = resolveTargetBot()
  }
  if ('error' in resolved) {
    return resolved.error
  }
  const { bot } = resolved
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  if (!useAppStore.getState().getKnownWorktreeById(worktreeId, bot.hostId)) {
    await useAppStore
      .getState()
      .fetchFolderWorkspaces({ runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(bot)) })
      .catch(() => undefined)
  }
  const outcome =
    itemNumber !== undefined
      ? await openBotItemNumber({ bot, group: false }, itemNumber, openBotHome, { always: bot })
      : await openBotItemUid({ bot, group: false }, itemUid!, openBotHome, { always: bot })
  if (outcome === 'unreachable') {
    return fail(
      requestId,
      'action_unavailable',
      "Could not reach the host that owns this bot's items."
    )
  }
  if (outcome === 'missing') {
    return fail(
      requestId,
      'item_not_found',
      itemNumber !== undefined
        ? `Bot item #${itemNumber} was not found.`
        : `Bot item ${itemUid} was not found.`
    )
  }
  if (outcome === 'cancelled') {
    return fail(requestId, 'action_failed', 'Opening the bot item was cancelled.')
  }
  if (revealInSidebar === true) {
    revealCurrentWorkspaceInSidebar()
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
