import type { SessionTabLists } from '../publication/session-tab-lists-contract'

/** Call before a chat is closed for its replacement. The returned call shows the replacement on
 *  each device that was showing that chat; this computer's window keeps its own split groups. */
export function holdChatTabPlace(
  tabs: SessionTabLists,
  sessionId: string
): (nextSessionId: string) => void {
  const { mobileSessionTabsByWorktree, clientSessionTabSelections } = tabs
  const rowOf = (worktreeId: string, chat: string) =>
    mobileSessionTabsByWorktree
      .get(worktreeId)
      ?.tabs.find((tab) => tab.type === 'agent-session' && tab.sessionId === chat)
  const places = [...mobileSessionTabsByWorktree.keys()].flatMap((worktreeId) => {
    const row = rowOf(worktreeId, sessionId)
    return row
      ? [{ worktreeId, move: clientSessionTabSelections.holdShownTab(worktreeId, row.id) }]
      : []
  })
  return (nextSessionId) => {
    for (const { worktreeId, move } of places) {
      const next = rowOf(worktreeId, nextSessionId)
      if (next && move(next.id)) {
        tabs.notifyMobileSessionTabsChanged(worktreeId)
      }
    }
  }
}
