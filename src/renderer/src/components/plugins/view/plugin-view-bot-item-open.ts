import {
  PLUGIN_VIEW_REROUTE_WORKSPACE_CODE,
  type PluginViewReply,
  type PluginViewRequest
} from '../../../../../shared/plugins/view/plugin-view-protocol'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { ExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { openBotHome, readBots, readBotsEnabled, refreshBots } from '@/lib/bot-catalog'
import { botTarget, callBotRpc } from '@/lib/bot-hosts'
import { openBotItem } from '@/components/bots/items/bot-item-open'
import { isWorkspaceOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { RuntimeRpcCallError } from '@/runtime/rpc/calls/runtime-rpc-result'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStore } from '@/store'
import {
  folderWorkspaceKey,
  parseWorkspaceKey
} from '../../../../../shared/workspace/identity/workspace-scope'

type PluginViewFailure = Extract<PluginViewReply, { ok: false }>

const fail = (
  requestId: string,
  code: string,
  message: string,
  reroute?: { workspaceId: string; hostId?: string }
): PluginViewFailure => ({
  requestId,
  ok: false,
  code,
  message,
  ...(reroute ? { reroute } : {})
})

function resolveTargetBot(
  request: Extract<PluginViewRequest, { kind: 'open-bot-item' }>
): { bot: Bot } | { error: PluginViewFailure } {
  const { requestId, workspaceId, botId, hostId } = request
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
  return bot ? { bot } : { error: fail(requestId, 'bot_not_found', 'No bot matches the given id.') }
}

/** `botItem.open`: opens a bot's Home and jumps straight to one of its tracked items in the Items panel. */
export async function openBotItemFromPlugin(
  request: Extract<PluginViewRequest, { kind: 'open-bot-item' }>,
  revealInSidebarTarget: (target: { id: string; hostId?: ExecutionHostId }) => void,
  signal?: AbortSignal
): Promise<PluginViewReply> {
  const { requestId, itemNumber, itemUid, revealInSidebar } = request
  const cancelled = (): PluginViewFailure =>
    fail(requestId, 'cancelled', 'Opening the bot item was cancelled.')
  if (signal?.aborted) {
    return cancelled()
  }
  if (!readBotsEnabled()) {
    return fail(requestId, 'action_unavailable', 'Bots are turned off in Orca.')
  }
  let resolved = resolveTargetBot(request)
  if ('error' in resolved && resolved.error.code === 'bot_not_found') {
    await refreshBots()
    if (signal?.aborted) {
      return cancelled()
    }
    resolved = resolveTargetBot(request)
  }
  if ('error' in resolved) {
    return resolved.error
  }
  const { bot } = resolved
  const worktreeId = folderWorkspaceKey(bot.folderWorkspaceId)
  // Another window owns this bot: let main forward once and await that window's real outcome
  // (including revealInSidebar inside the owning window).
  if (!isWorkspaceOwnedByThisWindow(worktreeId, bot.hostId)) {
    return fail(
      requestId,
      PLUGIN_VIEW_REROUTE_WORKSPACE_CODE,
      'This bot is owned by another window.',
      { workspaceId: worktreeId, hostId: bot.hostId }
    )
  }
  if (!useAppStore.getState().getKnownWorktreeById(worktreeId, bot.hostId)) {
    await useAppStore
      .getState()
      .fetchFolderWorkspaces({ runtimeEnvironmentId: runtimeTargetEnvironmentId(botTarget(bot)) })
      .catch(() => undefined)
    if (signal?.aborted) {
      return cancelled()
    }
  }
  const itemRef = itemNumber !== undefined ? String(itemNumber) : itemUid!
  const shown = await callBotRpc<{ item: BotItem }>(
    bot,
    'bots.items.owner.show',
    { botId: bot.id, item: itemRef, newest: true },
    signal ? { signal } : undefined
  ).catch((error: unknown) => {
    if (signal?.aborted || (error instanceof Error && error.name === 'AbortError')) {
      return 'cancelled' as const
    }
    if (
      error instanceof RuntimeRpcCallError &&
      (error.code === 'not_found' || error.code === 'forbidden')
    ) {
      return 'missing' as const
    }
    return 'unreachable' as const
  })
  if (signal?.aborted || shown === 'cancelled') {
    return cancelled()
  }
  if (shown === 'unreachable') {
    return fail(
      requestId,
      'action_unavailable',
      "Could not reach the host that owns this bot's items."
    )
  }
  if (shown === 'missing' || shown.item.owner.botId !== bot.id) {
    return fail(
      requestId,
      'item_not_found',
      itemNumber !== undefined
        ? `Bot item #${itemNumber} was not found.`
        : `Bot item ${itemUid} was not found.`
    )
  }
  if (!openBotHome(bot)) {
    return fail(requestId, 'action_failed', "Orca cannot open that agent's Home.")
  }
  openBotItem(bot, shown.item.uid, shown.item.owner.botId)
  if (revealInSidebar === true) {
    revealInSidebarTarget({ id: worktreeId, hostId: bot.hostId })
  }
  return { requestId, ok: true }
}
