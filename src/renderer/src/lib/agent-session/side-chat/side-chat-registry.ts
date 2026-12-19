import {
  CLOSE_TERMINAL_PANE_EVENT,
  SET_TERMINAL_PANE_TITLE_EVENT,
  type CloseTerminalPaneDetail,
  type SetTerminalPaneTitleDetail
} from '@/constants/terminal'
import { translate } from '@/i18n/i18n'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { sendLayoutCommandToOwner } from '@/runtime/workspace-layout/commands/layout-owner-command'
import { hasRegisteredRuntimeTerminalTab } from '@/runtime/hosted-terminals/mounted-surfaces/mounted-terminal-tab-registry'
import { runtimeEnvironmentIdUnlessTwin } from '@/lib/workspace/ownership/resolve-owner'
import { isTabOwnedByThisWindow } from '@/lib/workspace/ownership/window-ownership-client'
import type { AppState } from '@/store/types'
import { makePaneKey, parsePaneKey } from '../../../../../shared/workspace-layout/stable-pane-id'
import { collectLeafIds } from '../../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import type { AgentStatusEntry } from '../../../../../shared/agent-status/contracts/agent-status-types'
import { isSideChatProviderSession } from '../../../../../shared/agent-launch/side-chat/side-chat'

export type SideChat = {
  tabId: string
  worktreeId: string
  parentLeafId: string
  sideLeafId: string
  /** The conversation it forked; a parent that moves to another one leaves it behind. */
  parentSessionId: string
}

type TrackedSideChat = SideChat & { mounted: boolean; title: string | null; startFailed: boolean }

// Why in memory only: side chats are ephemeral, so a restart must not bring the pairing back.
const sideChatsBySideKey = new Map<string, TrackedSideChat>()
let lastStatuses: AppState['agentStatusByPaneKey'] | null = null
let lastLayouts: AppState['terminalLayoutsByTabId'] | null = null

/** App-lifetime watcher: keeps side titles current, closes side chats with their parent, and sweeps restored ones. */
export function installSideChatTracking(): () => void {
  const unsubscribe = subscribeAppStoreKeys(
    ['agentStatusByPaneKey', 'terminalLayoutsByTabId'],
    () => syncSideChats(useAppStore.getState())
  )
  syncSideChats(useAppStore.getState())
  return () => {
    unsubscribe()
    lastStatuses = null
    lastLayouts = null
  }
}

export function registerSideChat(sideChat: SideChat): void {
  sideChatsBySideKey.set(makePaneKey(sideChat.tabId, sideChat.sideLeafId), {
    ...sideChat,
    mounted: false,
    title: null,
    startFailed: false
  })
}

/** Main refused the split; a pane it kept to show the failure still mounts and stays paired. */
export function noteSideChatSplitFailed(sideChat: SideChat): void {
  const tracked = sideChatsBySideKey.get(makePaneKey(sideChat.tabId, sideChat.sideLeafId))
  if (tracked) {
    tracked.startFailed = true
  }
}

/** Its pane is in the layout or still on its way; only a refused split that drew none is not. */
export function isSideChatPending(sideChat: SideChat): boolean {
  const tracked = sideChatsBySideKey.get(makePaneKey(sideChat.tabId, sideChat.sideLeafId))
  return tracked !== undefined && (tracked.mounted || !tracked.startFailed)
}

export function unregisterSideChat(sideChat: SideChat): void {
  sideChatsBySideKey.delete(makePaneKey(sideChat.tabId, sideChat.sideLeafId))
}

export function findSideChatForParent(tabId: string, parentLeafId: string): SideChat | null {
  for (const sideChat of sideChatsBySideKey.values()) {
    if (sideChat.tabId === tabId && sideChat.parentLeafId === parentLeafId) {
      return sideChat
    }
  }
  return null
}

export function findSideChatBySide(tabId: string, sideLeafId: string): SideChat | null {
  return sideChatsBySideKey.get(makePaneKey(tabId, sideLeafId)) ?? null
}

export function sideChatTitle(parent: AgentStatusEntry | undefined): string {
  const base = translate('components.sideChat.title', 'Side chat · from main')
  const status = parentStatusLabel(parent)
  return status ? `${base} · ${status}` : base
}

function parentStatusLabel(parent: AgentStatusEntry | undefined): string | null {
  switch (parent?.state) {
    case 'working':
      return translate('components.sideChat.mainWorking', 'main working')
    case 'blocked':
      return translate('components.sideChat.mainNeedsApproval', 'main needs approval')
    case 'waiting':
      return translate('components.sideChat.mainNeedsInput', 'main needs input')
    case 'done':
      return parent.interrupted
        ? translate('components.sideChat.mainInterrupted', 'main interrupted')
        : translate('components.sideChat.mainFinished', 'main finished')
    case undefined:
      return null
  }
}

function layoutHasLeaf(state: AppState, tabId: string, leafId: string): boolean {
  return collectLeafIds(state.terminalLayoutsByTabId[tabId]?.root).includes(leafId)
}

const pendingCloses = new Set<string>()

/** A mounted tab closes it as the user would; a parked tab has no pane to take that, so main closes it there. */
function closePane(
  pane: { worktreeId: string; tabId: string; leafId: string },
  lastPaneCloseReason: CloseTerminalPaneDetail['lastPaneCloseReason']
): void {
  const { worktreeId, tabId, leafId } = pane
  const key = makePaneKey(tabId, leafId)
  if (pendingCloses.has(key)) {
    return
  }
  pendingCloses.add(key)
  // Why deferred: closing re-enters the store, which is mid-notification here.
  setTimeout(() => {
    pendingCloses.delete(key)
    const closeInWindow = (): void => {
      const detail: CloseTerminalPaneDetail = { tabId, leafId, lastPaneCloseReason }
      window.dispatchEvent(new CustomEvent(CLOSE_TERMINAL_PANE_EVENT, { detail }))
    }
    if (
      hasRegisteredRuntimeTerminalTab(tabId, worktreeId) ||
      !sendLayoutCommandToOwner(
        worktreeId,
        { type: 'closePane', tabId, leafId },
        { apply: () => {}, asToday: closeInWindow }
      )
    ) {
      closeInWindow()
    }
  }, 0)
}

/** Through the layout owner, so the title waits in the layout until main's frame mounts the pane. */
function showSideChatTitle(sideChat: SideChat, title: string): void {
  const { tabId, worktreeId, sideLeafId: leafId } = sideChat
  const showInWindow = (): void => {
    const detail: SetTerminalPaneTitleDetail = { tabId, leafId, title }
    window.dispatchEvent(new CustomEvent(SET_TERMINAL_PANE_TITLE_EVENT, { detail }))
  }
  // Deferred like closes: sending re-enters the store, which is mid-notification here.
  setTimeout(() => {
    if (
      !sendLayoutCommandToOwner(
        worktreeId,
        { type: 'renamePane', tabId, leafId, title },
        { apply: () => {}, asToday: showInWindow }
      )
    ) {
      showInWindow()
    }
  }, 0)
}

function syncSideChats(state: AppState): void {
  if (state.agentStatusByPaneKey === lastStatuses && state.terminalLayoutsByTabId === lastLayouts) {
    return
  }
  lastStatuses = state.agentStatusByPaneKey
  lastLayouts = state.terminalLayoutsByTabId
  syncTrackedSideChats(state)
  closeOrphanedSideChats(state)
}

function syncTrackedSideChats(state: AppState): void {
  for (const [sideKey, sideChat] of sideChatsBySideKey) {
    if (!layoutHasLeaf(state, sideChat.tabId, sideChat.sideLeafId)) {
      // The split lands after registration; only a side pane seen before has closed.
      if (sideChat.mounted || !state.terminalLayoutsByTabId[sideChat.tabId]) {
        sideChatsBySideKey.delete(sideKey)
      }
      continue
    }
    sideChat.mounted = true
    const parent = state.agentStatusByPaneKey.get(
      makePaneKey(sideChat.tabId, sideChat.parentLeafId)
    )
    const parentSessionId = parent?.providerSession?.id
    // A parent closed, or moved to another conversation in place, discards its side chat.
    if (
      !layoutHasLeaf(state, sideChat.tabId, sideChat.parentLeafId) ||
      (parentSessionId !== undefined && parentSessionId !== sideChat.parentSessionId)
    ) {
      sideChatsBySideKey.delete(sideKey)
      // Discarding the side chat is a consequence of the user's action, so a paired host ends it too.
      closePane({ ...sideChat, leafId: sideChat.sideLeafId }, 'user')
      continue
    }
    const title = sideChatTitle(parent)
    if (title !== sideChat.title) {
      sideChat.title = title
      showSideChatTitle(sideChat, title)
    }
  }
}

/** A restored layout keeps side panes whose fork is gone, like Codex's expired side chats; close them. */
function closeOrphanedSideChats(state: AppState): void {
  for (const [paneKey, entry] of state.agentStatusByPaneKey) {
    if (
      !isSideChatProviderSession(entry.agentType, entry.providerSession) ||
      sideChatsBySideKey.has(paneKey)
    ) {
      continue
    }
    const pane = parsePaneKey(paneKey)
    const worktreeId = entry.worktreeId
    // Only the window that owns a local tab sweeps it: a paired client or another window may show a
    // side chat it did not open, and the execution host owns that pane.
    if (
      pane &&
      worktreeId &&
      layoutHasLeaf(state, pane.tabId, pane.leafId) &&
      !runtimeEnvironmentIdUnlessTwin(state, worktreeId) &&
      isTabOwnedByThisWindow(worktreeId, pane.tabId)
    ) {
      closePane({ worktreeId, ...pane }, 'cleanup')
    }
  }
}
