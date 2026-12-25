import { expect, it } from 'vitest'
import { chatPaneKey } from '../../../../../../shared/agent-session/view/chat-pane-address'
import { arrangeWorktreeAgentList } from './worktree-card-closed-chat-list'

const closed = (sessionId: string, createdAt: number, closedAt: number) => ({
  sessionId,
  workspaceId: 'one',
  agent: 'claude' as const,
  createdAt,
  closedAt,
  prompt: sessionId
})

it('lists the three most recently closed where they were created, never one that is open', () => {
  const open = [
    { paneKey: chatPaneKey('open-a'), placedAt: 30 },
    { paneKey: chatPaneKey('open-b'), placedAt: 10 }
  ]
  const chats = [
    closed('oldest', 5, 100),
    closed('open-a', 15, 900),
    closed('stale', 20, 90),
    closed('middle', 25, 300),
    closed('newest', 40, 400)
  ]
  const order = (showAll: boolean) =>
    arrangeWorktreeAgentList(open, chats, showAll).items.map((item) =>
      item.kind === 'open' ? item.paneKey : item.chat.sessionId
    )

  // Open rows keep the order they came in, even when it is not their creation order.
  expect(order(false)).toEqual(['oldest', 'middle', open[0].paneKey, open[1].paneKey, 'newest'])
  expect(order(true)).toEqual([
    'oldest',
    'stale',
    'middle',
    open[0].paneKey,
    open[1].paneKey,
    'newest'
  ])
  expect(arrangeWorktreeAgentList(open, chats, false).closedCount).toBe(4)
})
