import type { StateCreator } from 'zustand'
import type { ExecutionHostId } from '#shared/execution-host/execution-host'
import { findChatTabOnHost } from '@/runtime/native-chat/session-ownership/structured-agent-session-owner'
import { clientRunsWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import type { AppState } from '../../types'
import type { ClosedChatTabSnapshot } from './recently-closed-chat-tabs'
import type { RecentlyClosedTab } from './recently-closed-tab-list'

export type RecentlyClosedTabKind = 'terminal' | 'browser' | 'editor' | 'chat'
type ClosedTabEntry = { kind: RecentlyClosedTabKind; order: number; hostId?: ExecutionHostId }
type CloseHistory = Record<string, ClosedTabEntry[]>

// Cross-type history exceeds per-type cap 10; drained snapshot kinds are skipped on pop.
const MAX_RECENT_CLOSED_TAB_KINDS = 30
// Per-window history. A sequence distinguishes closes in the same millisecond and survives rekeying.
let closeOrder = 0

export function pushRecentlyClosedTabKind(
  map: CloseHistory | undefined,
  worktreeId: string,
  kind: RecentlyClosedTabKind,
  count = 1,
  hostId?: ExecutionHostId | null
): CloseHistory {
  // No-op pushes preserve identity for unrelated subscribers, like closeTab unread maps.
  if (count <= 0) {
    return map ?? {}
  }
  return {
    ...map,
    [worktreeId]: prependClosedTabEntries(map?.[worktreeId], kind, count, hostId)
  }
}

export function prependClosedTabEntries(
  previous: ClosedTabEntry[] = [],
  kind: RecentlyClosedTabKind,
  count: number,
  hostId?: ExecutionHostId | null
): ClosedTabEntry[] {
  const retained = Math.min(count, MAX_RECENT_CLOSED_TAB_KINDS)
  const entries: ClosedTabEntry[] = []
  closeOrder += retained
  for (let i = 0; i < retained; i++) {
    const order = closeOrder - i
    entries.push(hostId ? { kind, order, hostId } : { kind, order })
  }
  for (let i = 0; i < previous.length && entries.length < MAX_RECENT_CLOSED_TAB_KINDS; i++) {
    entries.push(previous[i])
  }
  return entries
}

/** Scan heads once on success. Only a miss needs the remaining closes in order. */
export function createClosedTabPicker(): (
  history: CloseHistory,
  accepts: (id: string) => boolean,
  skippedOrders: ReadonlySet<number>
) => string | null {
  let retries: { id: string; order: number }[] | undefined
  let first = true
  return (history, accepts, skippedOrders) => {
    if (first) {
      first = false
      let newest: string | null = null
      let order = 0
      for (const id of Object.keys(history)) {
        const head = history[id][0]
        if (head && head.order > order) {
          newest = id
          order = head.order
        }
      }
      if (newest === null || accepts(newest)) {
        return newest
      }
    }
    retries ??= Object.keys(history)
      .flatMap((id) => history[id].map(({ order }) => ({ id, order })))
      .sort((a, b) => a.order - b.order)
    let candidate = retries.at(-1)
    while (candidate) {
      const { id, order } = candidate
      // An unsupported server retries the same entry locally. Other misses remove or skip it.
      if (
        !skippedOrders.has(order) &&
        history[id]?.some((entry) => entry.order === order) &&
        accepts(id)
      ) {
        return id
      }
      retries.pop()
      candidate = retries.at(-1)
    }
    return null
  }
}

export type RecentlyClosedTabsSlice = {
  /** Newest-first close order across the terminal/browser/editor/chat reopen stacks
   *  so Cmd+Shift+T pops true cross-type MRU (Chrome/Ghostty semantics). */
  recentlyClosedTabKindsByWorktree: CloseHistory
  /** Newest-first user-closed chats, one per 'chat' entry above. */
  recentlyClosedChatTabsByWorktree: Record<string, ClosedChatTabSnapshot[]>
  recordClosedChatTab: (worktreeId: string, chat: ClosedChatTabSnapshot) => void
  /** A superseded chat stays in place until an open settles. */
  takeClosedChatTab: (worktreeId: string, order: number) => void
  /** Forgets this close of a chat and its older ones, however far back; a newer close stays listed. */
  dropClosedChatTab: (worktreeId: string, closed: ClosedChatTabSnapshot) => void
  /** Reopens one tab from anywhere in the list. Chats go through their host instead. */
  reopenListedClosedTab: (
    worktreeId: string,
    tab: Exclude<RecentlyClosedTab, { kind: 'chat' }>
  ) => void
  /** A server reopens its own tabs: drops the newest from this order, or all once it has none left. */
  dropServerClosedTabKinds: (worktreeId: string, dropped: 'newest' | 'all', through: number) => void
  /** Try one entry. After a stale entry the caller chooses the next workspace again. */
  reopenClosedTab: (
    worktreeId: string,
    nextWorkspace?: (history: CloseHistory) => string | null,
    index?: number
  ) => boolean | ClosedChatTabSnapshot
}

export const createRecentlyClosedTabsSlice: StateCreator<
  AppState,
  [],
  [],
  RecentlyClosedTabsSlice
> = (set, get) => ({
  recentlyClosedTabKindsByWorktree: {},
  recentlyClosedChatTabsByWorktree: {},

  recordClosedChatTab: (worktreeId, chat) =>
    set((s) => ({
      recentlyClosedChatTabsByWorktree: {
        ...s.recentlyClosedChatTabsByWorktree,
        [worktreeId]: [chat, ...(s.recentlyClosedChatTabsByWorktree[worktreeId] ?? [])].slice(
          0,
          MAX_RECENT_CLOSED_TAB_KINDS
        )
      },
      recentlyClosedTabKindsByWorktree: pushRecentlyClosedTabKind(
        s.recentlyClosedTabKindsByWorktree,
        worktreeId,
        'chat'
      )
    })),

  takeClosedChatTab: (worktreeId, order) => {
    const state = get()
    const entries = state.recentlyClosedTabKindsByWorktree[worktreeId]
    const index =
      entries?.findIndex((entry) => entry.order === order && entry.kind === 'chat') ?? -1
    if (index < 0) {
      return
    }
    const chats = state.recentlyClosedChatTabsByWorktree[worktreeId] ?? []
    const chatIndex = entries.slice(0, index).filter((entry) => entry.kind === 'chat').length
    set({
      recentlyClosedChatTabsByWorktree: {
        ...state.recentlyClosedChatTabsByWorktree,
        [worktreeId]: chats.toSpliced(chatIndex, 1)
      },
      recentlyClosedTabKindsByWorktree: {
        ...state.recentlyClosedTabKindsByWorktree,
        [worktreeId]: entries.toSpliced(index, 1)
      }
    })
  },

  dropClosedChatTab: (worktreeId, closed) =>
    set((s) => {
      const chats = s.recentlyClosedChatTabsByWorktree[worktreeId] ?? []
      const closedIndex = chats.indexOf(closed)
      if (closedIndex === -1) {
        return s
      }
      const isDropped = (chat: ClosedChatTabSnapshot | undefined, index: number): boolean =>
        index >= closedIndex &&
        chat?.sessionId === closed.sessionId &&
        chat.executionHostId === closed.executionHostId
      let chatIndex = 0
      return {
        recentlyClosedChatTabsByWorktree: {
          ...s.recentlyClosedChatTabsByWorktree,
          [worktreeId]: chats.filter((chat, index) => !isDropped(chat, index))
        },
        recentlyClosedTabKindsByWorktree: {
          ...s.recentlyClosedTabKindsByWorktree,
          [worktreeId]: (s.recentlyClosedTabKindsByWorktree[worktreeId] ?? []).filter(
            ({ kind }) => kind !== 'chat' || !isDropped(chats[chatIndex], chatIndex++)
          )
        }
      }
    }),

  reopenListedClosedTab: (worktreeId, tab) => {
    const state = get()
    // The workspace can change hosts while the pick waits its turn.
    if (!clientRunsWorkspace(state, worktreeId)) {
      return
    }
    if (tab.kind === 'terminal') {
      if (tab.closed.order !== undefined) {
        state.reopenClosedTerminalTab(worktreeId, tab.closed.order)
      }
      return
    }
    const stack: readonly RecentlyClosedTab['closed'][] =
      (tab.kind === 'browser'
        ? state.recentlyClosedBrowserTabsByWorktree
        : state.recentlyClosedEditorTabsByWorktree
      )[worktreeId] ?? []
    const index = stack.indexOf(tab.closed)
    if (index === -1) {
      return
    }
    let kindIndex = 0
    set((s) => ({
      recentlyClosedTabKindsByWorktree: {
        ...s.recentlyClosedTabKindsByWorktree,
        [worktreeId]: (s.recentlyClosedTabKindsByWorktree[worktreeId] ?? []).filter(
          ({ kind }) => kind !== tab.kind || kindIndex++ !== index
        )
      }
    }))
    if (tab.kind === 'browser') {
      state.reopenClosedBrowserTab(worktreeId, tab.closed.workspace.id)
    } else {
      state.reopenClosedEditorTab(worktreeId, tab.closed)
    }
  },

  dropServerClosedTabKinds: (worktreeId, dropped, through) =>
    set((s) => {
      const kinds = s.recentlyClosedTabKindsByWorktree[worktreeId] ?? []
      const target = kinds.find((entry) => entry.order === through)
      if (!target) {
        return s
      }
      const kept = kinds.filter(
        ({ kind, order, hostId }) =>
          kind === 'chat' ||
          (hostId && hostId !== target.hostId) ||
          (dropped === 'newest' ? order !== through : order > through)
      )
      const terminals = s.recentlyClosedTerminalTabsByWorktree[worktreeId]
      const remaining = terminals?.filter((snapshot) =>
        kept.some((entry) => entry.order === snapshot.order)
      )
      return {
        recentlyClosedTabKindsByWorktree: {
          ...s.recentlyClosedTabKindsByWorktree,
          [worktreeId]: kept
        },
        ...(remaining && remaining.length !== terminals.length
          ? {
              recentlyClosedTerminalTabsByWorktree: {
                ...s.recentlyClosedTerminalTabsByWorktree,
                [worktreeId]: remaining
              }
            }
          : {})
      }
    }),

  reopenClosedTab: (worktreeId, nextWorkspace, index = 0) => {
    const state = get()
    const entries = state.recentlyClosedTabKindsByWorktree[worktreeId]
    const kind = entries?.[index]?.kind
    if (!kind) {
      return false
    }
    if (kind === 'chat') {
      if (index > 0) {
        // Only non-chat entries with a different owner can precede this chat.
        const chat = state.recentlyClosedChatTabsByWorktree[worktreeId]?.[0]
        if (chat && !findChatTabOnHost(state, worktreeId, chat.sessionId, chat.executionHostId)) {
          return chat
        }
        state.takeClosedChatTab(worktreeId, entries[index].order)
        return false
      }
      // Session History may have brought several chats back. Publish their removal once.
      let id: string | null = worktreeId
      const history = state.recentlyClosedTabKindsByWorktree
      const chats = state.recentlyClosedChatTabsByWorktree
      let remaining = history
      let snapshots = chats
      while (id && remaining[id]?.[0]?.kind === 'chat') {
        const chat = snapshots[id]?.[0]
        if (chat && !findChatTabOnHost(state, id, chat.sessionId, chat.executionHostId)) {
          if (remaining === history) {
            return chat
          }
          break
        }
        if (remaining === history) {
          remaining = { ...history }
          snapshots = { ...chats }
        }
        remaining[id] = remaining[id].slice(1)
        snapshots[id] = snapshots[id]?.slice(1) ?? []
        id = nextWorkspace ? nextWorkspace(remaining) : worktreeId
      }
      set({
        recentlyClosedTabKindsByWorktree: remaining,
        recentlyClosedChatTabsByWorktree: snapshots
      })
      return false
    }
    if (kind === 'terminal') {
      return state.reopenClosedTerminalTab(worktreeId, entries[index].order)
    }
    set({
      recentlyClosedTabKindsByWorktree: {
        ...state.recentlyClosedTabKindsByWorktree,
        [worktreeId]: entries.toSpliced(index, 1)
      }
    })
    return kind === 'browser'
      ? get().reopenClosedBrowserTab(worktreeId) !== null
      : get().reopenClosedEditorTab(worktreeId)
  }
})
