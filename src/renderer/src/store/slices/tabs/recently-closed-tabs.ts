import type { StateCreator } from 'zustand'
import { clientRunsWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import type { AppState } from '../../types'
import type { ClosedChatTabSnapshot } from './recently-closed-chat-tabs'
import type { RecentlyClosedTab } from './recently-closed-tab-list'

export type RecentlyClosedTabKind = 'terminal' | 'browser' | 'editor' | 'chat'

// Cross-type history exceeds per-type cap 10; drained snapshot kinds are skipped on pop.
const MAX_RECENT_CLOSED_TAB_KINDS = 30

export function pushRecentlyClosedTabKind(
  map: Record<string, RecentlyClosedTabKind[]> | undefined,
  worktreeId: string,
  kind: RecentlyClosedTabKind,
  count = 1
): Record<string, RecentlyClosedTabKind[]> {
  // No-op pushes preserve identity for unrelated subscribers, like closeTab unread maps.
  if (count <= 0) {
    return map ?? {}
  }
  // Thousands of close-all entries beyond history cap cannot affect reopen order.
  const retainedCount = Math.min(count, MAX_RECENT_CLOSED_TAB_KINDS)
  return {
    ...map,
    [worktreeId]: [
      ...(Array(retainedCount).fill(kind) as RecentlyClosedTabKind[]),
      ...(map?.[worktreeId] ?? [])
    ].slice(0, MAX_RECENT_CLOSED_TAB_KINDS)
  }
}

export type RecentlyClosedTabsSlice = {
  /** Newest-first close order across the terminal/browser/editor/chat reopen stacks
   *  so Cmd+Shift+T pops true cross-type MRU (Chrome/Ghostty semantics). */
  recentlyClosedTabKindsByWorktree: Record<string, RecentlyClosedTabKind[]>
  /** Newest-first user-closed chats, one per 'chat' entry above. */
  recentlyClosedChatTabsByWorktree: Record<string, ClosedChatTabSnapshot[]>
  /** Also puts back a chat whose reopen the user moved on from. */
  recordClosedChatTab: (worktreeId: string, chat: ClosedChatTabSnapshot) => void
  /** Takes the chat off the list when the newest closed tab is one. */
  takeClosedChatTab: (worktreeId: string) => ClosedChatTabSnapshot | null
  /** Forgets this close of a chat and its older ones, however far back; a newer close stays listed. */
  dropClosedChatTab: (worktreeId: string, closed: ClosedChatTabSnapshot) => void
  /** Reopens one tab from anywhere in the list. Chats go through their host instead. */
  reopenListedClosedTab: (
    worktreeId: string,
    tab: Exclude<RecentlyClosedTab, { kind: 'chat' }>
  ) => void
  /** A server reopens its own tabs: drops the newest from this order, or all once it has none left. */
  dropServerClosedTabKinds: (worktreeId: string, dropped: 'newest' | 'all') => void
  /** A chat comes back as its snapshot: only its host can show it, so the caller opens it. */
  reopenClosedTab: (worktreeId: string) => boolean | ClosedChatTabSnapshot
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

  takeClosedChatTab: (worktreeId) => {
    while (get().recentlyClosedTabKindsByWorktree[worktreeId]?.[0] === 'chat') {
      const [chat, ...older] = get().recentlyClosedChatTabsByWorktree[worktreeId] ?? []
      set((s) => ({
        recentlyClosedChatTabsByWorktree: {
          ...s.recentlyClosedChatTabsByWorktree,
          [worktreeId]: older
        },
        recentlyClosedTabKindsByWorktree: {
          ...s.recentlyClosedTabKindsByWorktree,
          [worktreeId]: (s.recentlyClosedTabKindsByWorktree[worktreeId] ?? []).slice(1)
        }
      }))
      // Session History, or a host that refused the close, may have brought it back already.
      const isOpen = get().unifiedTabsByWorktree[worktreeId]?.some(
        (tab) => tab.contentType === 'agent-session' && tab.entityId === chat?.sessionId
      )
      if (chat && !isOpen) {
        return chat
      }
    }
    return null
  },

  dropClosedChatTab: (worktreeId, closed) =>
    set((s) => {
      const chats = s.recentlyClosedChatTabsByWorktree[worktreeId] ?? []
      const closedIndex = chats.indexOf(closed)
      if (closedIndex === -1) {
        return s
      }
      const isDropped = (chat: ClosedChatTabSnapshot | undefined, index: number): boolean =>
        index >= closedIndex && chat?.sessionId === closed.sessionId
      let chatIndex = 0
      return {
        recentlyClosedChatTabsByWorktree: {
          ...s.recentlyClosedChatTabsByWorktree,
          [worktreeId]: chats.filter((chat, index) => !isDropped(chat, index))
        },
        recentlyClosedTabKindsByWorktree: {
          ...s.recentlyClosedTabKindsByWorktree,
          [worktreeId]: (s.recentlyClosedTabKindsByWorktree[worktreeId] ?? []).filter(
            (kind) => kind !== 'chat' || !isDropped(chats[chatIndex], chatIndex++)
          )
        }
      }
    }),

  reopenListedClosedTab: (worktreeId, tab) => {
    const state = get()
    const stack: readonly RecentlyClosedTab['closed'][] =
      (tab.kind === 'terminal'
        ? state.recentlyClosedTerminalTabsByWorktree
        : tab.kind === 'browser'
          ? state.recentlyClosedBrowserTabsByWorktree
          : state.recentlyClosedEditorTabsByWorktree
      )[worktreeId] ?? []
    const index = stack.indexOf(tab.closed)
    // The workspace can change hosts while the pick waits its turn.
    if (index === -1 || !clientRunsWorkspace(state, worktreeId)) {
      return
    }
    let kindIndex = 0
    set((s) => ({
      recentlyClosedTabKindsByWorktree: {
        ...s.recentlyClosedTabKindsByWorktree,
        [worktreeId]: (s.recentlyClosedTabKindsByWorktree[worktreeId] ?? []).filter(
          (kind) => kind !== tab.kind || kindIndex++ !== index
        )
      }
    }))
    if (tab.kind === 'terminal') {
      state.reopenClosedTerminalTab(worktreeId, tab.closed)
    } else if (tab.kind === 'browser') {
      state.reopenClosedBrowserTab(worktreeId, tab.closed.workspace.id)
    } else {
      state.reopenClosedEditorTab(worktreeId, tab.closed)
    }
  },

  dropServerClosedTabKinds: (worktreeId, dropped) =>
    set((s) => {
      const kinds = s.recentlyClosedTabKindsByWorktree[worktreeId] ?? []
      const newest = kinds.findIndex((kind) => kind !== 'chat')
      return {
        recentlyClosedTabKindsByWorktree: {
          ...s.recentlyClosedTabKindsByWorktree,
          [worktreeId]: kinds.filter(
            (kind, index) => kind === 'chat' || (dropped === 'newest' && index !== newest)
          )
        }
      }
    }),

  reopenClosedTab: (worktreeId) => {
    // Kind entries can outlive tighter/deduped snapshots; skip drained kinds, bounded by one shift per entry.
    for (;;) {
      const chat = get().takeClosedChatTab(worktreeId)
      if (chat) {
        return chat
      }
      let kind: RecentlyClosedTabKind | undefined
      set((s) => {
        const kinds = s.recentlyClosedTabKindsByWorktree[worktreeId] ?? []
        kind = kinds[0]
        if (!kind) {
          return s
        }
        return {
          recentlyClosedTabKindsByWorktree: {
            ...s.recentlyClosedTabKindsByWorktree,
            [worktreeId]: kinds.slice(1)
          }
        }
      })
      if (!kind) {
        return false
      }
      const reopened =
        kind === 'terminal'
          ? get().reopenClosedTerminalTab(worktreeId)
          : kind === 'browser'
            ? get().reopenClosedBrowserTab(worktreeId) !== null
            : get().reopenClosedEditorTab(worktreeId)
      if (reopened) {
        return true
      }
    }
  }
})
