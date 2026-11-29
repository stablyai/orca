/** What the window shows: its workspace and that workspace's focused tab. */
export type ChatOpenView = {
  activeWorktreeId: string | null
  focusedTabId: string | null
  focusedSessionId: string | null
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
