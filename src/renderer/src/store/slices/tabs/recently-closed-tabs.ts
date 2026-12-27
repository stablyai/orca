import type { StateCreator } from 'zustand'
import { clientRunsWorkspace } from '@/lib/workspace/ownership/resolve-owner'
import type { WorktreeOperationRouteState } from '@/lib/workspace/ownership/worktree-operation-route'
import type { AppState } from '../../types'
import type { ClosedChatTabSnapshot } from './recently-closed-chat-tabs'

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

type ClosedTabReopenState = Pick<
  AppState,
  | 'recentlyClosedTabKindsByWorktree'
  | 'recentlyClosedTerminalTabsByWorktree'
  | 'recentlyClosedBrowserTabsByWorktree'
  | 'recentlyClosedEditorTabsByWorktree'
  | 'recentlyClosedChatTabsByWorktree'
  | 'unifiedTabsByWorktree'
> &
  WorktreeOperationRouteState

/** Whether this window's own list still holds a tab to reopen; a paired server may hold others. */
export function hasClosedTabToReopen(state: ClosedTabReopenState, worktreeId: string): boolean {
  const kinds = state.recentlyClosedTabKindsByWorktree[worktreeId] ?? []
  // A reopen uses up one chat per 'chat' entry, so older chats beyond those are out of reach.
  const reachableChats = (state.recentlyClosedChatTabsByWorktree[worktreeId] ?? []).slice(
    0,
    kinds.filter((kind) => kind === 'chat').length
  )
  // Kind entries can outlive their snapshots, so each needs one behind it.
  return kinds.some((kind) => {
    switch (kind) {
      case 'terminal':
        // reopenClosedTerminalTab refuses a workspace whose host is unclear.
        return (
          Boolean(state.recentlyClosedTerminalTabsByWorktree[worktreeId]?.length) &&
          clientRunsWorkspace(state, worktreeId)
        )
      case 'browser':
        return Boolean(state.recentlyClosedBrowserTabsByWorktree[worktreeId]?.length)
      case 'editor':
        return Boolean(state.recentlyClosedEditorTabsByWorktree[worktreeId]?.length)
      case 'chat':
        return reachableChats.some((chat) => !isChatOpen(state, worktreeId, chat.sessionId))
    }
  })
}

/** Session History, or a host that refused the close, may have brought it back already. */
function isChatOpen(
  state: Pick<AppState, 'unifiedTabsByWorktree'>,
  worktreeId: string,
  sessionId: string
): boolean {
  return Boolean(
    state.unifiedTabsByWorktree[worktreeId]?.some(
      (tab) => tab.contentType === 'agent-session' && tab.entityId === sessionId
    )
  )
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
      if (chat && !isChatOpen(get(), worktreeId, chat.sessionId)) {
        return chat
      }
    }
    return null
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
