import { OPEN_SIDE_CHAT_EVENT, type OpenSideChatDetail } from '@/constants/terminal'
import type { PaneManager } from '@/lib/pane-manager/pane-manager'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import { findSideChatBySide } from '@/lib/agent-session/side-chat/side-chat-registry'
import {
  isSideChatAgent,
  isSideChatProviderSession
} from '../../../../../shared/agent-launch/side-chat/side-chat'
import { focusLeaf, sideChatMenuMode, toggleSideChatFromPane } from './side-chat-actions'

// A parked tab mounts after its menu asked; the request waits this long for it.
const PENDING_OPEN_MS = 10_000
const pendingOpenAtByTabId = new Map<string, number>()

/** The tab menu's Open Side Chat; a parked tab takes it once its panes mount. */
export function requestSideChatInTab(tabId: string): void {
  pendingOpenAtByTabId.set(tabId, Date.now())
  const detail: OpenSideChatDetail = { tabId }
  window.dispatchEvent(new CustomEvent(OPEN_SIDE_CHAT_EVENT, { detail }))
}

export function takePendingSideChatInTab(tabId: string): boolean {
  const requestedAt = pendingOpenAtByTabId.get(tabId)
  pendingOpenAtByTabId.delete(tabId)
  return requestedAt !== undefined && Date.now() - requestedAt < PENDING_OPEN_MS
}

/** Tab menus have no pane under the pointer: open or focus the side chat of the active pane when it takes part, else of the tab's first Claude or omp pane. */
export function openSideChatInTab(args: {
  manager: PaneManager
  tabId: string
  worktreeId: string
}): void {
  pendingOpenAtByTabId.delete(args.tabId)
  const state = useAppStore.getState()
  const active = args.manager.getActivePane()
  // Already in its side chat: Open keeps it there.
  if (active && findSideChatBySide(args.tabId, active.leafId)) {
    focusLeaf(args.manager, active.leafId)
    return
  }
  const pane =
    active && sideChatMenuMode(state, args.tabId, active.leafId) === 'open'
      ? active
      : args.manager
          .getPanes()
          .find((candidate) => sideChatMenuMode(state, args.tabId, candidate.leafId) === 'open')
  if (pane) {
    toggleSideChatFromPane({ ...args, pane })
  }
}

export function tabHasSideChatAgentPane(
  statuses: AppState['agentStatusByPaneKey'],
  tabId: string
): boolean {
  for (const paneKey of statuses.keysForTab(tabId)) {
    const entry = statuses.get(paneKey)
    if (
      isSideChatAgent(entry?.agentType) &&
      !isSideChatProviderSession(entry?.agentType, entry?.providerSession)
    ) {
      return true
    }
  }
  return false
}
