import { expect, it } from 'vitest'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import { uniqueGroupReads } from './bot-group-item-merge'

it('deduplicates only list-derived needs, preserving asks and the independent host badge', () => {
  const member = (id: string, scoped: boolean, version: number, needsYou: number) => {
    const items = [makeTestBotItem(1, { status: 'needs_you', version })]
    return {
      bot: makeTestBot({ id }),
      seenEventId: '',
      needsYou,
      list: {
        scoped,
        items,
        shown: items,
        staleDays: null,
        closedTotal: 0,
        closedEnded: true,
        closedEnd: null
      }
    }
  }
  const { reads } = uniqueGroupReads(
    [
      member('everywhere', false, 1, 1),
      member('scoped', true, 2, 2),
      member('current', true, 3, 1)
    ],
    1000
  )
  expect(reads.map((read) => read.needsYou)).toEqual([1, 1, 1])
})
