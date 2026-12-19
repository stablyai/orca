// @vitest-environment happy-dom
import { expect, it } from 'vitest'
import type { AgentJournalRenderItem } from '../../../../../../shared/agent-session/journal/agent-session-journal-types'
import type { NativeChatFindResult } from '../../../../../../shared/native-chat/find/native-chat-session-find'
import { mergeNativeChatFindMatches, nativeChatFindHostIndexAt } from './native-chat-host-find'

function match(text: string, itemId?: string): Range {
  const row = document.createElement('div')
  if (itemId !== undefined) {
    row.dataset.nativeChatFindEntry = itemId
  }
  const node = document.createTextNode(text)
  row.append(node)
  const range = document.createRange()
  range.selectNodeContents(node)
  return range
}

it('keeps stored hit positions fixed when a file card or quote chip mounts', () => {
  const result: NativeChatFindResult = {
    totalMatches: 3,
    complete: true,
    match: null,
    before: 0,
    covered: [
      { itemId: 'prompt', sequence: 1, startIndex: 0, count: 1 },
      { itemId: 'answer', sequence: 3, startIndex: 2, count: 1 }
    ]
  }
  const prompt = match('Learn', 'prompt')
  const answer = match('Learn', 'answer')
  const card = match('learning.md')
  const quote = match('Learning more')
  const live = match('Learning now', 'pending-local')
  const items = new Map()
  const range = { from: 1, to: 3 }
  const withoutCards = mergeNativeChatFindMatches([prompt, answer, live], result, range, items)
  const withCards = mergeNativeChatFindMatches(
    [prompt, card, quote, answer, live],
    result,
    range,
    items
  )

  expect(withoutCards.total).toBe(4)
  expect(withCards.total).toBe(4)
  expect(withoutCards.positions).toEqual([0, 2, 3])
  expect(withCards.positions).toEqual([0, -1, -1, 2, 3])
  expect(nativeChatFindHostIndexAt(withCards, 1)).toBe(1)
})

it('keeps a settling reply in Find until the host counts it', () => {
  const running = {
    itemId: 'reply',
    revision: 1,
    sequence: 1,
    observedAt: 1,
    turnScope: { kind: 'thread' },
    body: {
      kind: 'message',
      role: 'assistant',
      state: 'running',
      blocks: [{ type: 'text', text: 'Learn' }]
    }
  } satisfies AgentJournalRenderItem
  const completed: AgentJournalRenderItem = {
    ...running,
    revision: 2,
    body: { ...running.body, state: 'completed' }
  }
  const outside: AgentJournalRenderItem = { ...completed, itemId: 'outside', sequence: 2 }
  const drawn = [match('Learn', 'reply'), match('Learn', 'outside')]
  const stale: NativeChatFindResult = {
    complete: true,
    totalMatches: 1,
    before: 0,
    covered: [],
    match: null
  }
  const items = (reply: AgentJournalRenderItem) =>
    new Map([
      [reply.itemId, reply],
      [outside.itemId, outside]
    ])
  const answeredRange = { from: 1, to: 1 }

  const whileRunning = mergeNativeChatFindMatches(drawn, stale, answeredRange, items(running))
  const whileSettling = mergeNativeChatFindMatches(drawn, stale, answeredRange, items(completed))
  const fresh: NativeChatFindResult = {
    ...stale,
    totalMatches: 2,
    covered: [{ itemId: 'reply', sequence: 1, count: 1, startIndex: 0 }]
  }
  const afterRefresh = mergeNativeChatFindMatches(drawn, fresh, answeredRange, items(completed))

  expect(whileRunning).toEqual({ total: 2, positions: [0, -1], extrasAt: [0] })
  expect(whileSettling).toEqual({ total: 2, positions: [0, -1], extrasAt: [0] })
  expect(afterRefresh).toEqual({ total: 2, positions: [0, -1], extrasAt: [] })
})
