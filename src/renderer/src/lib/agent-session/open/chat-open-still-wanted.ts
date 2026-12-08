import { selectFocusedTab } from '@/lib/focused-chat-workers'
import { useAppStore } from '@/store'
import type { AppState } from '@/store/types'
import type { StructuredSessionOpenSource } from '../../../../../shared/agent-session/view/open-structured-agent-session'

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

/** Deps that bring no `current` of their own yield to a tab the person picked since the open began. */
export function withChatOpenPickFence<T extends { current?: () => boolean }>(
  deps: T,
  source: StructuredSessionOpenSource
): T {
  if (deps.current) {
    return deps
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
    return deps
  }
  const start = readChatOpenView(useAppStore.getState())
  return {
    ...deps,
    current: () => chatOpenStillWanted(start, readChatOpenView(useAppStore.getState()), target)
  }
}
