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
  stillWanted: (sessionId?: string | null) => boolean
  resetBaseline: () => void
  stop: () => void
}

/** Watches same-workspace tab picks and latches cancellation on the first superseding pick,
 *  so switching A -> B -> A while an open is in flight never restores permission. */
export function watchChatOpenPickFence(target: {
  worktreeId: string
  sessionId?: string | null
}): ChatOpenPickFence {
  let baseline = readChatOpenView(useAppStore.getState())
  let superseded = false
  let unsubscribe: (() => void) | null = null
  const check = (state: AppState, sessionId?: string | null): boolean => {
    if (superseded) {
      return false
    }
    const ok = chatOpenStillWanted(baseline, readChatOpenView(state), {
      worktreeId: target.worktreeId,
      sessionId: sessionId ?? target.sessionId ?? ''
    })
    if (!ok) {
      superseded = true
      unsubscribe?.()
      unsubscribe = null
    }
    return ok
  }
  unsubscribe = observeActiveChatOpen((state) => {
    check(state)
  })
  return {
    stillWanted: (sessionId) => check(useAppStore.getState(), sessionId),
    resetBaseline: () => {
      if (!superseded) {
        baseline = readChatOpenView(useAppStore.getState())
      }
    },
    stop: () => {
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
