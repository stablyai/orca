import { unfoldBotFolder } from './bot-folder-storage'
import { useAppStore } from '@/store'
import {
  BOTS_GROUP_KEY,
  BOT_GROUPS_GROUP_KEY
} from '../../../../shared/sidebar-list/sections/group-keys'
import {
  selectBotGroupsListed,
  selectBotsListed,
  sidebarSectionVisibility
} from '@/components/sidebar/sidebar-section-visibility'
import { botSidebarVirtualScrollers } from './bot-sidebar-virtual-scroll'
import { botSidebarHostShown } from '../../../../shared/bots/bot-sidebar-host-filter'
import { isSharedBotHost } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import {
  canHidePoppedOut,
  isBotWindow,
  isSecondaryAppWindow
} from '@/lib/workspace/ownership/window-ownership-client'
import { getWorkspaceMarkerWindowKey } from '@/lib/workspace/ownership/window-ownership-index'
import type { ExecutionHostId } from '../../../../shared/execution-host/execution-host'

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
  foldGroupKey = BOTS_GROUP_KEY,
  getList
}: {
  /** `botSidebarEntryKey`: the row's `data-bot-sidebar-entry`, host-qualified. */
  sidebarKey: string
  isCurrent: () => boolean
  focusName: boolean
  /** Sidebar search has already committed its list with flushSync. */
  defer?: boolean
  foldGroupKey?: string
  /** The scrolling list; read at the frame, after the unfold has mounted it. */
  getList?: () => HTMLElement | null
}): () => void {
  const resolveList =
    getList ??
    (() =>
      document.querySelector<HTMLElement>(
        foldGroupKey === BOT_GROUPS_GROUP_KEY
          ? '[data-bot-groups-sidebar-list]'
          : '[data-bot-sidebar-list]:not([data-bot-groups-sidebar-list])'
      ))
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
  const unfolding =
    foldGroupKey === BOTS_GROUP_KEY &&
    !resolveList()?.hasAttribute('data-bot-window-chat-list') &&
    unfoldBotFolder(sidebarKey, () => !cancelled && isCurrent())
  const store = useAppStore.getState()
  if (sectionFolded(store, foldGroupKey)) {
    store.toggleCollapsedGroup(foldGroupKey)
  }
  let retries = defer ? 1 : 0
  let sought = false
  let seekDeadline: number | null = unfolding ? performance.now() + READY_DEADLINE_MS : null
  const step = (): void => {
    frame = null
    if (cancelled || !isCurrent()) {
      return
    }
    const found = findListedRow(sidebarKey, resolveList)
    if (!found) {
      const list = resolveList()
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

function sectionFolded(
  state: ReturnType<typeof useAppStore.getState>,
  foldGroupKey: string
): boolean {
  if (!state.collapsedGroups.has(foldGroupKey)) {
    return false
  }
  const { projects, bots, botGroups, threads } = sidebarSectionVisibility(
    state.settings,
    selectBotsListed(state) || selectBotGroupsListed(state)
  )
  const otherSection =
    foldGroupKey === BOT_GROUPS_GROUP_KEY
      ? projects || bots || threads
      : projects || botGroups || threads
  return isSecondaryAppWindow() || otherSection
}

export type BotSidebarSearchSection = 'bots' | 'bot-groups'

// Each bot sidebar section's search hides only its own list while showing results.
const sidebarSearchHasQuery: Record<BotSidebarSearchSection, boolean> = {
  bots: false,
  'bot-groups': false
}

export function setBotSidebarSearchHasQuery(
  hasQuery: boolean,
  section: BotSidebarSearchSection = 'bots'
): void {
  sidebarSearchHasQuery[section] = hasQuery
}

function entryRevealTarget(kind: RevealableEntry['kind']): {
  foldGroupKey: string
  section: BotSidebarSearchSection
  useBotGroupsSection: boolean
} {
  const useBotGroupsSection = kind === 'group' && !isBotWindow()
  return {
    foldGroupKey: useBotGroupsSection ? BOT_GROUPS_GROUP_KEY : BOTS_GROUP_KEY,
    section: useBotGroupsSection ? 'bot-groups' : 'bots',
    useBotGroupsSection
  }
}

/**
 * Whether Cmd+K may reveal this entry: the sidebar shows its unfolded section, the entry is listed under
 * the current view options, and that section's own search isn't showing results. When false, nothing changes.
 */
export function canRevealBotSidebarEntry(entry: RevealableEntry): boolean {
  const state = useAppStore.getState()
  const { foldGroupKey, section, useBotGroupsSection } = entryRevealTarget(entry.kind)
  const sectionListed = useBotGroupsSection ? selectBotGroupsListed(state) : selectBotsListed(state)
  return (
    state.sidebarOpen &&
    !sectionFolded(state, foldGroupKey) &&
    (state.sidebarBody ?? 'workspaces') !== 'agents' &&
    sectionListed &&
    !(entry.kind === 'bot' && entry.paused && state.botSidebarView.hidePausedBots) &&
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
    botSidebarHostShown(entry.hostId, state.botsVisibleHostIds, isSharedBotHost) &&
    !sidebarSearchHasQuery[section]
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

/** Focus sits inside the opened tab's own pane (its chat, room or terminal), not just its workspace. */
function destinationTabHasFocus(tabId: string): boolean {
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
 * Cmd+K's reveal: once the opened tab has committed and holds focus, scrolls to an already-unfolded row,
 * never moving focus. Every step re-checks, live: no newer palette opening or selection, still within the
 * deadline, focus still in that tab, and the entry still listed under the current view options.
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
  const deadline = performance.now() + READY_DEADLINE_MS
  const live = (): boolean =>
    generation === currentBotPaletteGeneration() && performance.now() < deadline
  const eligible = (): boolean => {
    const entry = readEntry()
    return entry !== null && canRevealBotSidebarEntry(entry)
  }
  const wait = (): void => {
    if (!live()) {
      return
    }
    if (!destinationTabHasFocus(destinationTabId)) {
      requestAnimationFrame(wait)
      return
    }
    const entry = readEntry()
    revealBotSidebarRow({
      sidebarKey,
      foldGroupKey: entry ? entryRevealTarget(entry.kind).foldGroupKey : BOTS_GROUP_KEY,
      // Checked right before the unfold and in each deferred frame: nothing changes once any fails.
      isCurrent: () => live() && destinationTabHasFocus(destinationTabId) && eligible(),
      focusName: false
    })
  }
  requestAnimationFrame(wait)
}
