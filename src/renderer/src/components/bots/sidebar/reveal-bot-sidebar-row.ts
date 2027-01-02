import { unfoldBotFolder } from '../folders/bot-folder-storage'
import { hydrateBotPins, isBotPin } from './ordering/bot-pins'
import { useAppStore } from '@/store'
import { selectFocusedTab } from '@/lib/focused-chat-workers'
import { selectSidebarShowingAgents } from '@/lib/activity-center-enabled'
import type { TabContentType } from '#shared/workspace-layout/tab-groups/tab-types'
import { BOTS_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import {
  selectBotsListed,
  sidebarSectionVisibility
} from '@/components/sidebar/sidebar-section-visibility'
import { botSidebarVirtualScrollers } from './rows/bot-sidebar-virtual-scroll'
import { botSidebarHostShown } from '#shared/bots/sidebar/bot-sidebar-host-filter'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import {
  canHidePoppedOut,
  isSecondaryAppWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import {
  readEffectiveBotsVisibleHostIds,
  resolveBotHostSectionKeyForReveal
} from './hosts/bot-sidebar-host-state'

type RevealableEntry = {
  kind: 'bot' | 'group'
  paused: boolean
  hostId: ExecutionHostId
  homeWorkspaceKey?: string
}

const READY_DEADLINE_MS = 500

// One owner for "show a Bots row": the sidebar search (focuses the row's name) and Cmd+K (never moves focus).

/** Scrolls only the bot list, never its overflow-hidden ancestors, so the sidebar shell can't shift. */
function scrollListToRow(list: HTMLElement, row: HTMLElement): void {
  const listBox = list.getBoundingClientRect()
  const rowBox = row.getBoundingClientRect()
  if (rowBox.top < listBox.top) {
    list.scrollTop -= listBox.top - rowBox.top
  } else if (rowBox.bottom > listBox.bottom) {
    list.scrollTop += rowBox.bottom - listBox.bottom
  }
}

function findListedRow(
  sidebarKey: string,
  getList: () => HTMLElement | null
): { list: HTMLElement; row: HTMLElement } | null {
  const list = getList()
  const row = list?.querySelector<HTMLElement>(
    `[data-bot-sidebar-entry="${CSS.escape(sidebarKey)}"]`
  )
  return list && row ? { list, row } : null
}

/**
 * Unfolds Bots if folded, then scrolls the entry's row into the list's view.
 * Checks `isCurrent` before unfolding and before scrolling or focusing. Returns a cancel.
 */
export function revealBotSidebarRow({
  sidebarKey,
  isCurrent,
  focusName,
  defer = true,
  getList = () => document.querySelector<HTMLElement>('[data-bot-sidebar-list]')
}: {
  /** `botSidebarEntryKey`: the row's `data-bot-sidebar-entry`, host-qualified. */
  sidebarKey: string
  isCurrent: () => boolean
  focusName: boolean
  /** Sidebar search has already committed its list with flushSync. */
  defer?: boolean
  /** The scrolling list; read at the frame, after the unfold has mounted it. */
  getList?: () => HTMLElement | null
}): () => void {
  let frame: number | null = null
  let cancelled = false
  const cancel = (): void => {
    cancelled = true
    if (frame !== null) {
      cancelAnimationFrame(frame)
      frame = null
    }
  }
  if (!isCurrent()) {
    return cancel
  }
  const unfolding = unfoldBotFolder(sidebarKey, () => !cancelled && isCurrent())
  const store = useAppStore.getState()
  if (botsFolded(store)) {
    store.toggleCollapsedGroup(BOTS_GROUP_KEY)
  }
  const hostKey = resolveBotHostSectionKeyForReveal({
    sidebarKey,
    state: store,
    statuses: readRuntimeStatuses(),
    isShared: isSharedBotHost
  })
  const unfoldedHost = Boolean(hostKey && store.collapsedGroups.has(hostKey))
  if (hostKey && unfoldedHost) {
    store.toggleCollapsedGroup(hostKey)
  }
  let retries = defer ? 1 : 0
  let sought = false
  let seekDeadline: number | null =
    unfolding || unfoldedHost ? performance.now() + READY_DEADLINE_MS : null
  const step = (): void => {
    frame = null
    if (cancelled || !isCurrent()) {
      return
    }
    const found = findListedRow(sidebarKey, getList)
    if (!found) {
      const list = getList()
      if (!sought && list && botSidebarVirtualScrollers.get(list)?.(sidebarKey)) {
        sought = true
        seekDeadline = performance.now() + READY_DEADLINE_MS
      }
      if (seekDeadline === null ? retries-- > 0 : performance.now() < seekDeadline) {
        frame = requestAnimationFrame(step)
      }
      return
    }
    const card = found.row.querySelector<HTMLElement>('[data-worktree-card-surface]')
    scrollListToRow(found.list, card ?? found.row)
    if (focusName) {
      found.row
        .querySelector<HTMLElement>('[data-worktree-title-inline-rename]')
        ?.closest<HTMLElement>('[tabindex="0"]')
        ?.focus({ preventScroll: true })
    }
  }
  if (defer) {
    frame = requestAnimationFrame(step)
  } else {
    step()
  }
  return cancel
}

/** Alone in the sidebar, Bots is always open, whatever fold is saved. */
export function botsFolded(state: ReturnType<typeof useAppStore.getState>): boolean {
  if (!state.collapsedGroups.has(BOTS_GROUP_KEY)) {
    return false
  }
  const { projects, threads } = sidebarSectionVisibility(state.settings, selectBotsListed(state))
  return isSecondaryAppWindow() || projects || threads
}

// The sidebar's bot search hides the list while it shows results; a reveal then has nothing to show.
let sidebarSearchHasQuery = false

export function setBotSidebarSearchHasQuery(hasQuery: boolean): void {
  sidebarSearchHasQuery = hasQuery
}

/**
 * Whether Cmd+K may reveal this entry: the sidebar shows an unfolded Bots section, the entry is listed under
 * the current view options, and the sidebar's own search isn't showing results. When false, nothing changes.
 */
export function canRevealBotSidebarEntry(entry: RevealableEntry, sidebarKey: string): boolean {
  const state = useAppStore.getState()
  const hidesPaused = state.botSidebarView.hidePausedBots && !isBotPin(sidebarKey)
  const visibleHostIds = readEffectiveBotsVisibleHostIds({
    state,
    statuses: readRuntimeStatuses(),
    isShared: isSharedBotHost
  })
  return (
    state.sidebarOpen &&
    !botsFolded(state) &&
    !selectSidebarShowingAgents(state) &&
    selectBotsListed(state) &&
    !(entry.kind === 'bot' && entry.paused && hidesPaused) &&
    !(
      entry.kind === 'bot' &&
      state.botSidebarView.hideSharedBots &&
      isSharedBotHost(entry.hostId)
    ) &&
    !(
      state.botSidebarView.hidePoppedOutBots &&
      canHidePoppedOut() &&
      entry.homeWorkspaceKey !== undefined &&
      getWorkspaceMarkerWindowKey(entry.homeWorkspaceKey, entry.hostId) !== null
    ) &&
    botSidebarHostShown(entry.hostId, visibleHostIds, isSharedBotHost) &&
    !sidebarSearchHasQuery
  )
}

// A palette selection made, or a palette opened, after a bot's open began supersedes its reveal.
let paletteSelectionGeneration = 0

export function advanceBotPaletteGeneration(): number {
  paletteSelectionGeneration += 1
  return paletteSelectionGeneration
}

export function currentBotPaletteGeneration(): number {
  return paletteSelectionGeneration
}

/** Tabs that take focus as they open; an editor or browser tab may never, so showing it is enough. */
const FOCUS_TAKING_TABS: ReadonlySet<TabContentType> = new Set([
  'agent-session',
  'room',
  'terminal'
])

/** The opened tab is the one in use: it holds focus, or it takes none and is the tab on screen. */
function destinationTabReady(tabId: string): boolean {
  if (tabHoldsFocus(tabId)) {
    return true
  }
  const state = useAppStore.getState()
  const shown =
    state.activeView === 'terminal' ? selectFocusedTab(state, state.activeWorktreeId) : null
  return shown?.id === tabId && !FOCUS_TAKING_TABS.has(shown.contentType)
}

/** Focus sits inside the tab's own pane (its chat, room or terminal), not just its workspace. */
function tabHoldsFocus(tabId: string): boolean {
  const active = document.activeElement
  if (!(active instanceof Element)) {
    return false
  }
  const id = CSS.escape(tabId)
  return (
    active.closest(
      `[data-structured-agent-session-overlay-tab-id="${id}"], [data-room-overlay-tab-id="${id}"], [data-terminal-tab-id="${id}"]`
    ) !== null
  )
}

/**
 * Cmd+K's reveal: once the opened tab is ready (above), scrolls to an already-unfolded row,
 * never moving focus. Every step re-checks, live: no newer palette opening or selection, still within the
 * deadline, that tab still the one in use, and the entry still listed under the current view options.
 */
export function revealBotSidebarRowAfterOpen({
  sidebarKey,
  readEntry,
  generation,
  destinationTabId
}: {
  sidebarKey: string
  /** The entry as it is now: null once removed. */
  readEntry: () => RevealableEntry | null
  generation: number
  /** The tab the open showed: the bot's chat, the group's room, or the home's active tab. */
  destinationTabId: string
}): void {
  hydrateBotPins()
  const deadline = performance.now() + READY_DEADLINE_MS
  const live = (): boolean =>
    generation === currentBotPaletteGeneration() && performance.now() < deadline
  const eligible = (): boolean => {
    const entry = readEntry()
    return entry !== null && canRevealBotSidebarEntry(entry, sidebarKey)
  }
  const wait = (): void => {
    if (!live()) {
      return
    }
    if (!destinationTabReady(destinationTabId)) {
      requestAnimationFrame(wait)
      return
    }
    revealBotSidebarRow({
      sidebarKey,
      // Checked right before the unfold and in each deferred frame: nothing changes once any fails.
      isCurrent: () => live() && destinationTabReady(destinationTabId) && eligible(),
      focusName: false
    })
  }
  requestAnimationFrame(wait)
}
