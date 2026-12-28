import { selectFocusedTab } from '@/lib/focused-chat-workers'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { StructuredSessionOpenSource } from '../../../../../shared/agent-session/view/open-structured-agent-session'
import { observeActiveChatOpen } from './chat-open-intent'

/** What the window shows: its workspace and that workspace's focused tab. */
export type ChatOpenView = {
  activeWorktreeId: string | null
  focusedTabId: string | null
  focusedSessionId: string | null
}

export function readChatOpenView(state: AppState): ChatOpenView {
  const tab =
    state.groupsByWorktree && state.activeGroupIdByWorktree && state.unifiedTabsByWorktree
      ? selectFocusedTab(state, state.activeWorktreeId)
      : null
  return {
    activeWorktreeId: state.activeWorktreeId ?? null,
    focusedTabId: tab?.id ?? null,
    focusedSessionId: tab?.contentType === 'agent-session' ? tab.entityId : null
  }
}

/** A chat open still waiting on its host yields once the person picks another tab in the same
 *  workspace, so a slow thread-chat open never lands over a Home picked since and takes its typing. */
export function chatOpenStillWanted(
  start: ChatOpenView,
  now: ChatOpenView,
  target: { worktreeId: string; sessionId: string }
): boolean {
  const pickedHereSince =
    start.activeWorktreeId === target.worktreeId &&
    now.activeWorktreeId === target.worktreeId &&
    now.focusedTabId !== start.focusedTabId
  return !pickedHereSince || now.focusedSessionId === target.sessionId
}

export type ChatOpenPickFence = {
  setSessionId: (sessionId: string | null) => void
  stillWanted: (sessionId?: string | null) => boolean
  resetBaseline: () => void
  stop: () => void
}

/** Watches same-workspace tab picks and latches cancellation on the first superseding pick,
 *  so switching A -> B -> A while an open is in flight never restores permission. When
 *  `sessionId` is omitted until the host answers, picks are checked once `setSessionId` lands. */
export function watchChatOpenPickFence(target: {
  worktreeId: string
  sessionId?: string
  onSuperseded?: () => void
}): ChatOpenPickFence {
  let baseline = readChatOpenView(useAppStore.getState())
  let knownSession = target.sessionId !== undefined
  let resolvedSessionId = target.sessionId ?? ''
  const pendingPickedSessions = new Set<string>()
  let superseded = false
  let unsubscribe: (() => void) | null = null
  const supersede = (): false => {
    superseded = true
    pendingPickedSessions.clear()
    unsubscribe?.()
    unsubscribe = null
    target.onSuperseded?.()
    return false
  }
  const observe = (state: AppState): void => {
    if (superseded) {
      return
    }
    const now = readChatOpenView(state)
    const pickedHereSince =
      baseline.activeWorktreeId === target.worktreeId &&
      now.activeWorktreeId === target.worktreeId &&
      now.focusedTabId !== baseline.focusedTabId
    if (!pickedHereSince) {
      return
    }
    if (knownSession) {
      if (now.focusedSessionId !== resolvedSessionId) {
        supersede()
      }
      return
    }
    if (!now.focusedSessionId) {
      supersede()
      return
    }
    pendingPickedSessions.add(now.focusedSessionId)
    if (pendingPickedSessions.size > 1) {
      supersede()
    }
  }
  unsubscribe = observeActiveChatOpen(observe)
  return {
    setSessionId: (sessionId) => {
      if (superseded) {
        return
      }
      knownSession = true
      resolvedSessionId = sessionId ?? ''
      for (const picked of pendingPickedSessions) {
        if (picked !== resolvedSessionId) {
          supersede()
          return
        }
      }
      pendingPickedSessions.clear()
      observe(useAppStore.getState())
    },
    stillWanted: (sessionId) => {
      if (superseded) {
        return false
      }
      const expected = sessionId !== undefined ? (sessionId ?? '') : resolvedSessionId
      if (
        !chatOpenStillWanted(baseline, readChatOpenView(useAppStore.getState()), {
          worktreeId: target.worktreeId,
          sessionId: expected
        })
      ) {
        return supersede()
      }
      return true
    },
    resetBaseline: () => {
      if (!superseded) {
        baseline = readChatOpenView(useAppStore.getState())
      }
    },
    stop: () => {
      pendingPickedSessions.clear()
      unsubscribe?.()
      unsubscribe = null
    }
  }
}

/** Deps that bring no `current` of their own yield to a tab the person picked since the open began. */
export function withChatOpenPickFence<T extends { current?: () => boolean }>(
  deps: T,
  source: StructuredSessionOpenSource
): { deps: T; stop: () => void } {
  if (deps.current) {
    return { deps, stop: () => {} }
  }
  const target =
    source.kind === 'history'
      ? {
          worktreeId: source.structuredSession.workspaceId,
          sessionId: source.structuredSession.sessionId
        }
      : source.kind === 'notification'
        ? { worktreeId: source.worktreeId, sessionId: source.sessionId }
        : undefined
  if (!target) {
    return { deps, stop: () => {} }
  }
  const fence = watchChatOpenPickFence(target)
  return {
    deps: { ...deps, current: () => fence.stillWanted() },
    stop: fence.stop
  }
}
