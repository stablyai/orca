// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { botRefKey } from '@/lib/bot-hosts'
import { makeTestBot } from '../../../../shared/bots/bot.test-fixture'
import { groupBotItems } from '../../../../shared/bots/bot-item-groups'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../shared/bots/bot-items'
import { useBotItemWalk } from './items/use-bot-item-walk'
import type { BotItemsClosedPage } from './items/use-bot-items-shown-list'
import type { GroupClosedMemberRead } from './bot-group-closed-page-load'
import { useGroupPagedClosedItems } from './bot-group-items-scope'

afterEach(cleanup)

function member(
  bot: GroupClosedMemberRead['bot'],
  scopeKey: string,
  page: Promise<BotItemsClosedPage> | null,
  items: BotItem[] = []
): GroupClosedMemberRead {
  return {
    bot,
    scopeKey,
    itemsFresh: true,
    retryItems: null,
    list: {
      read: { items, counts: {}, seenEventId: 'e1', nextClosedCursor: page ? '30:4' : undefined },
      loadMoreClosed: page ? () => page : null
    }
  }
}

function memberClosed({ list }: GroupClosedMemberRead) {
  return {
    closed: list.read?.items ?? [],
    more: Boolean(list.loadMoreClosed),
    endAt: list.loadMoreClosed ? 30 : null
  }
}

const done = (n: number) => makeTestBotItem(n, { status: 'done', lastActivityAt: 30 })
const canceled = (n: number) => makeTestBotItem(n, { status: 'canceled', lastActivityAt: 30 })

function openDone(key: string, pages: BotItemsClosedPage[]) {
  const bot = makeTestBot()
  const id = botRefKey(bot)
  const read = member(bot, id, null, [done(5), canceled(4)])
  read.list.read!.nextClosedCursor = '30:4'
  read.list.loadMoreClosed = async () => pages.shift()!
  const hook = renderHook(
    (current: GroupClosedMemberRead) => {
      const paging = useGroupPagedClosedItems(
        [current],
        new Map([[id, id]]),
        { view: 'group', botIds: null, needsYou: false },
        new Map(),
        memberClosed
      )
      const groups = groupBotItems(memberClosed(current).closed, null, 100, '')
      return useBotItemWalk({ ...paging, groups, closedTotal: 3, closedEnded: false }, key, {
        done: 2,
        canceled: 1
      })
    },
    { initialProps: read }
  )
  act(() => hook.result.current.open('uid-5'))
  return { ...hook, read }
}

it('resumes a failed member once even when the next Done row is two pages away', async () => {
  const { result, rerender, read } = openDone('recover', [
    { items: [canceled(3)], more: true },
    { items: [done(2)], more: false }
  ])
  rerender({ ...read, itemsFresh: false, retryItems: () => {} })
  await act(async () => result.current.step(1))
  expect(result.current.failed).toBe(true)
  rerender(read)
  await act(async () => result.current.retry())
  expect(result.current.uid).toBe('uid-2')
  expect(result.current.failed).toBe(false)
})

it('keeps a Canceled row that moved to Done out of the opening Done walk', async () => {
  const { result, rerender, read } = openDone('moved', [{ items: [done(3)], more: false }])
  const items = [{ ...done(4), lastActivityAt: 31 }, done(5)]
  rerender({ ...read, list: { ...read.list, read: { ...read.list.read!, items } } })
  await act(async () => result.current.step(1))
  expect(result.current.uid).toBe('uid-3')
  expect(result.current.place).toEqual({ index: 2, total: 2 })
})
