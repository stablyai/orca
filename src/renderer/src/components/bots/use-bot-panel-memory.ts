// A bot's page opens with its panel showing until the owner closes it there; Orca then remembers, per bot.
// Leaving bots puts back how the panel was before, so other workspaces keep their own choice.
import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { selectRightSidebarOwnerId } from '@/lib/workspace/creation/worktree-creation-surface-state'
import { useBotForWorkspace } from './bot-workspace'

import { useResetOtherBotConnectorPage } from './bot-connector-page'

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

/** What the panel showed at one commit: the bot page (if any), open or closed, and the sidebar's last route request. */
export type BotPanelFrame = { botId: string | null; open: boolean; routeRequestId: number }

export type BotPanelStep = {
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
export function botPanelStep(
  previous: BotPanelFrame,
  current: BotPanelFrame,
  beforeBots: boolean | null,
  closedBots: ReadonlySet<string>
): BotPanelStep {
  const requested =
    current.routeRequestId !== previous.routeRequestId || current.open !== previous.open
  if (current.botId !== previous.botId) {
    if (current.botId) {
      const before = beforeBots ?? previous.open
      const wanted = !closedBots.has(current.botId)
      return requested || wanted === current.open
        ? { beforeBots: before }
        : { open: wanted, beforeBots: before }
    }
    return requested || beforeBots === null || beforeBots === current.open
      ? { beforeBots: null }
      : { open: beforeBots, beforeBots: null }
  }
  // The owner's own toggle is remembered; a reveal that opens the panel decides nothing for next time.
  return current.botId &&
    current.open !== previous.open &&
    current.routeRequestId === previous.routeRequestId
    ? { remember: { botId: current.botId, closed: !current.open }, beforeBots }
    : { beforeBots }
}

// The window's one right sidebar, kept across its unmounts: Settings and other full pages unmount it,
// and a fresh frame would take a bot page's own panel for the one from before bots.
type BotPanelMemory = { last: BotPanelFrame | null; beforeBots: boolean | null }
let memory: BotPanelMemory = { last: null, beforeBots: null }

export function resetBotPanelMemoryForTests(): void {
  memory = { last: null, beforeBots: null }
}

export function useBotPanelMemory(): void {
  // Creation is no bot's page: its panel is the one from before bots, and a toggle there is that one's.
  const bot = useBotForWorkspace(useAppStore(selectRightSidebarOwnerId))
  useResetOtherBotConnectorPage(bot)
  const botId = bot?.id ?? null
  const open = useAppStore((s) => s.rightSidebarOpen)
  const routeRequestId = useAppStore((s) => s.rightSidebarRouteRequestId)

  // Why an effect: the panel follows navigation, which arrives from many places outside this hook.
  useEffect(() => {
    const current = { botId, open, routeRequestId }
    const last = memory.last ?? { botId: null, open, routeRequestId }
    const step = botPanelStep(last, current, memory.beforeBots, readClosed())
    memory = { last: current, beforeBots: step.beforeBots }
    if (step.remember) {
      rememberClosed(step.remember.botId, step.remember.closed)
    }
    if (step.open !== undefined) {
      useAppStore.getState().setRightSidebarOpen(step.open)
    }
  }, [botId, open, routeRequestId])
}
