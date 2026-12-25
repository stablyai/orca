// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { groupBotItems } from '../../../../../shared/bots/bot-item-groups'
import { useBotItemWalk, type BotItemWalkList } from './use-bot-item-walk'

const closed = (number: number): BotItem => makeTestBotItem(number, { status: 'done' })

const groups = groupBotItems([], null, 0, '')
let bots = 0
afterEach(cleanup)

it.each([true, false])(
  'takes the concurrent board page before reading further (ended: %s)',
  async (ended) => {
    const key = `bot-${bots++}`
    const first = closed(5)
    const opposite = makeTestBotItem(4, { status: 'canceled' })
    const list: BotItemWalkList = {
      groups: { ...groups, closed: [first, opposite] },
      closedTotal: 4,
      closedEnded: false,
      read: { nextClosedCursor: '0:4' },
      loadMoreClosed: async () => ({ items: [closed(2)], more: false })
    }
    const { result, rerender } = renderHook(
      (shown: BotItemWalkList) => useBotItemWalk(shown, key, { done: 3, canceled: 1 }),
      { initialProps: list }
    )
    act(() => result.current.open('uid-5'))
    const rows = [closed(6), first, opposite, closed(3)]
    rerender({
      ...list,
      groups: { ...groups, closed: rows },
      read: { nextClosedCursor: ended ? undefined : '0:3' },
      closedEnded: ended,
      loadMoreClosed: ended ? null : list.loadMoreClosed
    })
    await act(async () => result.current.step(1))
    expect(result.current.uid).toBe('uid-3')
    expect(result.current.place).toEqual({ index: 2, total: ended ? 2 : 3 })
    if (!ended) {
      await act(async () => result.current.step(1))
      expect(result.current.uid).toBe('uid-2')
    }
  }
)
