// @vitest-environment happy-dom
import { expect, it } from 'vitest'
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
  const withoutCards = mergeNativeChatFindMatches([prompt, answer, live], result, items)
  const withCards = mergeNativeChatFindMatches([prompt, card, quote, answer, live], result, items)

  expect(withoutCards.total).toBe(4)
  expect(withCards.total).toBe(4)
  expect(withoutCards.positions).toEqual([0, 2, 3])
  expect(withCards.positions).toEqual([0, -1, -1, 2, 3])
  expect(nativeChatFindHostIndexAt(withCards, 1)).toBe(1)
})
