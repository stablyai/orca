import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import type { BotChangeScope } from '../../../shared/bots/core/bot-change-scope'
import { BotChangeNotices } from './bot-change-notices'

beforeEach(() => void vi.useFakeTimers())
afterEach(() => void vi.useRealTimers())

function host() {
  const sent: { at: number; items: readonly string[] }[] = []
  const start = Date.now()
  const notices = new BotChangeNotices({
    hasBots: () => true,
    emit: ({ itemUids }: BotChangeScope) =>
      void sent.push({ at: Date.now() - start, items: itemUids?.a ?? [] })
  })
  const change = (uid: string): void =>
    notices.changed({ botIds: ['a'], kinds: ['items'], itemUids: { a: [uid] } })
  return { sent, notices, change }
}

it('sends an ask within the quiet window at once, and leaves other changes to its end', () => {
  const { sent, notices, change } = host()
  change('first')
  vi.advanceTimersByTime(100)
  change('other')
  vi.advanceTimersByTime(100)
  expect(sent.map(({ items }) => items)).toEqual([['first']])
  change('ask')
  notices.hurry()
  vi.advanceTimersByTime(1)
  expect(sent[1]).toEqual({ at: 200, items: ['other', 'ask'] })
  // The next change waits a whole window again.
  change('later')
  vi.advanceTimersByTime(498)
  expect(sent).toHaveLength(2)
  vi.advanceTimersByTime(1)
  expect(sent[2]).toEqual({ at: 700, items: ['later'] })
})

it('cuts each window short once, so asks in a row neither flood readers nor get lost', () => {
  const { sent, notices, change } = host()
  const asks = Array.from({ length: 200 }, (_, index) => `ask-${index}`)
  for (const uid of asks) {
    change(uid)
    notices.hurry()
    vi.advanceTimersByTime(10)
  }
  vi.advanceTimersByTime(500)
  // 2 s of asks: two notices per 500 ms window at most, not 200.
  expect(sent.length).toBeLessThanOrEqual(9)
  expect(sent.flatMap(({ items }) => items)).toEqual(asks)
})
