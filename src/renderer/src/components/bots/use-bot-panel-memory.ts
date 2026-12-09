// A bot's page opens with its panel showing until the owner closes it there; Orca then remembers, per bot.
// Leaving bots puts back how the panel was before, so other workspaces keep their own choice.
import { useLayoutEffect } from 'react'
import { useAppStore } from '@/store'
import { selectRightSidebarOwnerId } from '@/lib/workspace/creation/worktree-creation-surface-state'
import type { RightSidebarState } from '@/store/slices/right-sidebar/right-sidebar-state'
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
type BotPanelFrame = {
  botId: string | null
  open: boolean
  openRequest: RightSidebarState['rightSidebarOpenRequest']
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
 * A request made on the creation surface belongs to the generic panel even when committed with cancel.
 */
function botPanelStep(
  previous: BotPanelFrame,
  current: BotPanelFrame,
  beforeBots: boolean | null,
  routeDuringCreation: boolean
): BotPanelStep {
  const toggled = current.open !== previous.open
  const genericOpen =
    current.openRequest !== previous.openRequest && current.openRequest?.duringCreation
      ? current.openRequest.open
      : undefined
  const routed = current.routeRequestId !== previous.routeRequestId && !routeDuringCreation
  const requested = (toggled && genericOpen === undefined) || routed
  if (current.botId !== previous.botId) {
    if (current.botId) {
      const before = genericOpen ?? beforeBots ?? previous.open
      return applyBotPanel(current.botId, current.open, before, requested)
    }
    return requested ||
      genericOpen !== undefined ||
      beforeBots === null ||
      beforeBots === current.open
      ? { beforeBots: null }
      : { open: beforeBots, beforeBots: null }
  }
  if (current.botId && genericOpen !== undefined) {
    // Left for creation and back within one commit: the toggle was the generic panel's.
    return applyBotPanel(current.botId, current.open, genericOpen, routed)
  }
  // The owner's own toggle is remembered; a reveal that opens the panel decides nothing for next time.
  return current.botId && toggled && !routed
    ? { remember: { botId: current.botId, closed: !current.open }, beforeBots }
    : { beforeBots }
}

function applyBotPanel(
  botId: string,
  open: boolean,
  beforeBots: boolean,
  requested: boolean
): BotPanelStep {
  if (requested) {
    return { beforeBots }
  }
  const wanted = !readClosed().has(botId)
  return wanted === open ? { beforeBots } : { open: wanted, beforeBots }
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
  const openRequest = useAppStore((s) => s.rightSidebarOpenRequest)
  const routeRequestId = useAppStore((s) => s.rightSidebarRouteRequestId)
  const routeDuringCreation = useAppStore((s) => s.rightSidebarRouteDuringCreation)

  // Why an effect: the panel follows navigation, which arrives from many places outside this hook.
  // Why layout: its correction re-renders before the browser paints, so a bot's panel never flashes.
  useLayoutEffect(() => {
    // StrictMode may replay this effect after the correction with the old render's open value.
    const current = {
      botId,
      open: useAppStore.getState().rightSidebarOpen,
      openRequest,
      routeRequestId
    }
    const last = memory.last ?? { ...current, botId: null }
    const step = botPanelStep(last, current, memory.beforeBots, routeDuringCreation)
    // The frame as written, so this hook's own open/close is not read back as the owner's.
    memory = { last: { ...current, open: step.open ?? current.open }, beforeBots: step.beforeBots }
    if (step.remember) {
      rememberClosed(step.remember.botId, step.remember.closed)
    }
    if (step.open !== undefined) {
      useAppStore.setState({ rightSidebarOpen: step.open })
    }
  }, [botId, open, openRequest, routeRequestId, routeDuringCreation])
}
