import { useAppStore } from '@/store/index'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { AppState } from '@/store/types'
import type { BrowserOpenResult } from './browser-link-destination'

type OpenedLink = Pick<BrowserOpenResult, 'worktreeId' | 'browserWorkspaceId'> & {
  sourceTabId: string
  /** A server's tab can be drawn a moment before it is selected. */
  wasFocused: boolean
}

let opened: OpenedLink | null = null
let stopWatching = (): void => {}
let movedOnCheck: ReturnType<typeof setTimeout> | undefined

// Pressing on a tab focuses its split, still on another tab, before the click selects it.
const MOVED_ON_AFTER_MS = 500

function forget(): void {
  opened = null
  stopWatching()
  clearTimeout(movedOnCheck)
  movedOnCheck = undefined
}

function focusedTabId(state: AppState, worktreeId: string): string | null | undefined {
  const groupId = state.activeGroupIdByWorktree[worktreeId]
  return state.groupsByWorktree[worktreeId]?.find((group) => group.id === groupId)?.activeTabId
}

function linkTab(state: AppState, link: OpenedLink) {
  return state.unifiedTabsByWorktree[link.worktreeId]?.find(
    (tab) => tab.contentType === 'browser' && tab.entityId === link.browserWorkspaceId
  )
}

function followLinkTab(state: AppState): void {
  if (!opened) {
    return
  }
  const { worktreeId, sourceTabId, wasFocused } = opened
  const tab = linkTab(state, opened)
  const focused = tab !== undefined && focusedTabId(state, worktreeId) === tab.id
  if (focused && state.activeWorktreeId === worktreeId) {
    opened.wasFocused = true
  } else if (!tab || wasFocused || state.activeWorktreeId !== worktreeId) {
    forget()
    const closed = !tab && wasFocused && state.activeWorktreeId === worktreeId
    const source = closed
      ? state.unifiedTabsByWorktree[worktreeId]?.find((item) => item.id === sourceTabId)
      : undefined
    if (source) {
      state.activateTab(sourceTabId, { worktreeId })
      // Also brings the shown content type along when the split changes.
      state.focusGroup(worktreeId, source.groupId)
    }
  } else {
    movedOnCheck ??= setTimeout(forgetIfMovedOn, MOVED_ON_AFTER_MS)
  }
}

/** Before the link's tab was ever focused: any tab but the source means the user moved on. */
function forgetIfMovedOn(): void {
  movedOnCheck = undefined
  if (!opened || opened.wasFocused) {
    return
  }
  const state = useAppStore.getState()
  const focused = focusedTabId(state, opened.worktreeId)
  if (focused && focused !== opened.sourceTabId && focused !== linkTab(state, opened)?.id) {
    forget()
  }
}

/** Closing a link's tab goes back to the tab it was clicked in, also in another split, unless the user moved on. */
export function returnToLinkSourceOnClose(result: BrowserOpenResult, sourceTabId: string): void {
  forget()
  const state = useAppStore.getState()
  const link = { ...result, sourceTabId, wasFocused: false }
  const tab = linkTab(state, link)
  const source = state.unifiedTabsByWorktree[result.worktreeId]?.find(
    (item) => item.id === sourceTabId
  )
  // In one split, closing already goes back to the tab used before.
  if (!tab || !source || source.groupId === tab.groupId) {
    return
  }
  opened = link
  stopWatching = subscribeAppStoreKeys(
    ['activeWorktreeId', 'activeGroupIdByWorktree', 'groupsByWorktree', 'unifiedTabsByWorktree'],
    () => followLinkTab(useAppStore.getState())
  )
  followLinkTab(state)
}
