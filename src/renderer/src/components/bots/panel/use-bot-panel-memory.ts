// A bot's page opens with its panel showing until the owner closes it there; Orca then remembers, per bot.
// Leaving bots puts back how the panel was before, so other workspaces keep their own choice; that choice
// lives in the store (and is what persists), so a restart or an unmounted sidebar cannot lose it.
import { useEffect, useRef } from 'react'
import { useAppStore } from '@/store'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { isTabWindow } from '@/lib/workspace/ownership/window-ownership-client'
import { useSharedBotPendingBot } from '@/lib/shared-bot-pending-open'
import { selectPendingCreationShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useBotForWorkspace } from '@/lib/bots/workspaces/bot-workspace'
import { isPluginPanelTabKey } from '#shared/plugins/frames/plugin-tab-key'
import type { ActiveRightSidebarTab } from '../../../../../shared/ui-chrome/ui-chrome-types'

import { useResetOtherBotConnectorPage } from '@/lib/bots/settings/bot-connector-page'

const CLOSED_KEY = 'orca.bots.panelClosed'

function readClosed(): Set<string> {
  try {
    const stored: unknown = JSON.parse(window.localStorage.getItem(CLOSED_KEY) ?? '[]')
    return new Set(Array.isArray(stored) ? stored.filter((id) => typeof id === 'string') : [])
  } catch {
    return new Set()
  }
}

function rememberClosed(botId: string, closed: boolean): void {
  const ids = readClosed()
  if (ids.has(botId) === closed) {
    return
  }
  if (closed) {
    ids.add(botId)
  } else {
    ids.delete(botId)
  }
  try {
    window.localStorage.setItem(CLOSED_KEY, JSON.stringify([...ids]))
  } catch {}
}

/** What the panel showed at one commit: the bot page (if any), open or closed, its tab, and the sidebar's last route request. */
type BotPanelFrame = {
  botId: string | null
  open: boolean
  pluginVisible: boolean
  tab: ActiveRightSidebarTab
  routeRequestId: number
}

type BotPanelStep = {
  /** Open or close the panel. */
  open?: boolean
  /** Remember the owner opened or closed this bot's panel. */
  remember?: { botId: string; closed: boolean }
  /** How the panel was before a bot's page took it over; null outside bots. */
  beforeBots: boolean | null
}

/**
 * Entering a bot's page applies its remembered panel; leaving bots puts back the panel from before.
 * A sidebar request made with the navigation (an Up next reveal, say) wins over both.
 */
function botPanelStep(
  previous: BotPanelFrame,
  current: BotPanelFrame,
  beforeBots: boolean | null,
  closedBots: ReadonlySet<string>
): BotPanelStep {
  const requested =
    current.routeRequestId !== previous.routeRequestId || current.open !== previous.open
  // Off bots always clears it, so a remount after leaving a bot page cannot keep a stale choice.
  if (!current.botId) {
    return requested || beforeBots === null || beforeBots === current.open
      ? { beforeBots: null }
      : { open: beforeBots, beforeBots: null }
  }
  if (current.botId !== previous.botId) {
    const before = beforeBots ?? previous.open
    const wanted = !closedBots.has(current.botId)
    // Keep the window’s active plugin open without changing the bot’s saved preference.
    return requested || previous.pluginVisible || wanted === current.open
      ? { beforeBots: before }
      : { open: wanted, beforeBots: before }
  }
  // The owner's own toggle is remembered; a reveal that opens the panel decides nothing for next time.
  return current.open !== previous.open && current.routeRequestId === previous.routeRequestId
    ? { remember: { botId: current.botId, closed: !current.open }, beforeBots }
    : { beforeBots }
}

type BotTabStep = {
  /** Put this tab back. */
  tab?: ActiveRightSidebarTab
  /** The workspace tab a bot page's tabs stand in for; null outside bots. */
  tabBeforeBots: ActiveRightSidebarTab | null
}

/** A bot page's tabs never become the workspace tab: leaving bots puts back the tab from before, unless the navigation routed the sidebar. */
function botTabStep(
  previous: BotPanelFrame,
  current: BotPanelFrame,
  tabBeforeBots: ActiveRightSidebarTab | null
): BotTabStep {
  if (!current.botId) {
    const requested = current.routeRequestId !== previous.routeRequestId
    return requested || tabBeforeBots === null || tabBeforeBots === current.tab
      ? { tabBeforeBots: null }
      : { tab: tabBeforeBots, tabBeforeBots: null }
  }
  return { tabBeforeBots: tabBeforeBots ?? previous.tab }
}

export function useBotPanelMemory(): void {
  // Creation is no bot's page: the panel from before bots shows there, and a cancel re-enters the bot's page.
  // The start page still counts as the bot's page, since the user can go back to it.
  const hostId = useAppStoreKey('activeWorkspaceExecutionHostId') ?? undefined
  const workspaceId = useAppStore((s) =>
    selectPendingCreationShown(s) ? null : s.activeWorktreeId
  )
  const bot = useBotForWorkspace(workspaceId, hostId)
  const pendingBot = useSharedBotPendingBot()
  useResetOtherBotConnectorPage(bot)
  // Popped-out single-tab windows own their right sidebar per window without bot-panel auto-open.
  const botId = isTabWindow() ? null : (bot?.id ?? null)
  const open = useAppStoreKey('rightSidebarOpen')
  const tab = useAppStoreKey('rightSidebarTab')
  const routeRequestId = useAppStoreKey('rightSidebarRouteRequestId')
  const pluginTab = useAppStoreKey(
    'rightSidebarEffectiveTab',
    (shown) => shown !== null && isPluginPanelTabKey(shown)
  )
  const pluginVisible = !!workspaceId && open && !pendingBot && pluginTab
  const last = useRef<BotPanelFrame>({
    botId: null,
    open,
    tab,
    routeRequestId,
    pluginVisible: false
  })

  // Why an effect: the panel follows navigation, which arrives from many places outside this hook.
  useEffect(() => {
    const current = { botId, open, tab, routeRequestId, pluginVisible }
    const { rightSidebarOpenBeforeBots: beforeBots, rightSidebarTabBeforeBots: tabBeforeBots } =
      useAppStore.getState()
    const step = botPanelStep(last.current, current, beforeBots, readClosed())
    const tabStep = botTabStep(last.current, current, tabBeforeBots)
    last.current = current
    if (step.remember) {
      rememberClosed(step.remember.botId, step.remember.closed)
    }
    if (
      step.open !== undefined ||
      step.beforeBots !== beforeBots ||
      tabStep.tab !== undefined ||
      tabStep.tabBeforeBots !== tabBeforeBots
    ) {
      // Why not setRightSidebarTab: a restore is no route request, so folder tab memory keeps its say.
      useAppStore.setState({
        rightSidebarOpenBeforeBots: step.beforeBots,
        rightSidebarTabBeforeBots: tabStep.tabBeforeBots,
        ...(step.open !== undefined && { rightSidebarOpen: step.open }),
        ...(tabStep.tab !== undefined && { rightSidebarTab: tabStep.tab })
      })
    }
  }, [botId, open, tab, routeRequestId, pluginVisible])
}
