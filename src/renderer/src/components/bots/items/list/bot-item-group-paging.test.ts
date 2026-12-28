// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { toast } from 'sonner'
import { afterEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { groupBotItems } from '#shared/bots/bot-item-groups'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { botItemsListKey, pruneBotItemGroupRows } from './bot-item-group-paging-memory'
import { useBotItemGroupPaging } from './BotItemGroupPaging'
import { BotItemsList } from './BotItemsList'

afterEach(() => {
  cleanup()
  vi.restoreAllMocks()
  pruneBotItemGroupRows(new Set())
  localStorage.clear()
})

type ListProps = Parameters<typeof BotItemsList>[0]
type Paging = Parameters<typeof useBotItemGroupPaging>[0]

const botA = { hostId: 'local', id: 'a' } as const
const key = (group: string, person = 'own', bot: { hostId: 'local'; id: string } = botA): string =>
  `${botItemsListKey(bot, person)}\n${group}`

function open(over: Partial<Paging> = {}) {
  const props: Paging = {
    memoryKey: key('needs_you'),
    revealTo: 0,
    loaded: 29,
    total: 29,
    held: false,
    settled: true,
    onReadMore: null,
    folded: false,
    ...over
  }
  return renderHook((next: Partial<Paging>) => useBotItemGroupPaging({ ...props, ...next }), {
    initialProps: {}
  })
}

it('keeps each group as far open as it was left, per panel, once its list unmounts', () => {
  const list = open()
  expect(list.result.current.listed).toBe(5)
  act(() => void list.result.current.showMore())
  expect(list.result.current.listed).toBe(13)
  list.unmount()

  // Back's row above the open end leaves it there; one past it opens the group down to it.
  expect(open({ revealTo: 3 }).result.current.listed).toBe(13)
  expect(open({ memoryKey: key('working') }).result.current.listed).toBe(5)
  expect(
    open({ memoryKey: key('needs_you', 'own', { ...botA, id: 'b' }) }).result.current.listed
  ).toBe(5)
  expect(open({ revealTo: 20 }).result.current.listed).toBe(20)

  pruneBotItemGroupRows(new Set(['local/b']))
  expect(open().result.current.listed).toBe(5)
})

it('stays open while the rows still load, and starts over once folded or once its rows fit', () => {
  const list = open()
  act(() => void list.result.current.showMore())
  list.unmount()

  const back = open()
  back.rerender({ loaded: 0, total: 0, settled: false })
  back.rerender({})
  expect(back.result.current.listed).toBe(13)
  back.rerender({ folded: true })
  back.rerender({})
  expect(back.result.current.listed).toBe(5)

  act(() => void back.result.current.showMore())
  back.rerender({ loaded: 0, total: 0 })
  back.rerender({})
  expect(back.result.current.listed).toBe(5)
})

it('reads Closed only when pressed, one page at a time, silent once its list is gone', async () => {
  const error = vi.spyOn(toast, 'error').mockReturnValue('')
  open({ memoryKey: key('closed'), loaded: 90, total: 90, revealTo: 61 }).unmount()

  const reads: PromiseWithResolvers<void>[] = []
  const onReadMore = (): Promise<void> => {
    reads.push(Promise.withResolvers<void>())
    return reads.at(-1)!.promise
  }
  const closed = { memoryKey: key('closed'), loaded: 50, total: 90, onReadMore }
  const back = open(closed)
  back.rerender({ loaded: 51 })
  back.rerender({})
  expect([reads.length, back.result.current.listed]).toEqual([0, 50])

  act(() => {
    void back.result.current.showMore()
    void back.result.current.showMore()
  })
  act(() => void back.result.current.showMore())
  expect(reads.length).toBe(1)
  back.rerender({ loaded: 90 })
  await act(async () => reads[0]!.resolve())
  expect([reads.length, back.result.current.listed]).toEqual([1, 58])

  back.unmount()
  const left = open({ ...closed, total: 200 })
  act(() => void left.result.current.showMore())
  left.unmount()
  await act(async () => reads[1]!.reject(new Error('cancelled')))
  expect(error).not.toHaveBeenCalled()
})

it('drops a running read once its list is only held for another view', async () => {
  const error = vi.spyOn(toast, 'error').mockReturnValue('')
  const read = Promise.withResolvers<void>()
  const closed = {
    memoryKey: key('closed'),
    loaded: 50,
    total: 200,
    onReadMore: () => read.promise
  }
  open({ ...closed, loaded: 90, revealTo: 45 }).unmount()

  // Pressed while part of the list still loads, so nothing but `held` tells the switch.
  const list = open({ ...closed, settled: false })
  act(() => void list.result.current.showMore())
  list.rerender({ held: true, onReadMore: null })
  await act(async () => read.reject(new Error('cancelled')))
  expect(error).not.toHaveBeenCalled()
  list.rerender({})
  expect([list.result.current.listed, list.result.current.moreReady]).toEqual([45, true])

  // A list still up says that its read failed.
  await act(async () => list.result.current.showMore())
  expect(error).toHaveBeenCalledTimes(1)
})

it('takes ids picked in another order as the same filter', () => {
  const picked = (botIds: string[]): string => botItemsListKey(botA, 'group', { botIds })
  expect(picked(['b', 'a'])).toBe(picked(['a', 'b']))
  expect(picked(['a'])).not.toBe(picked(['b']))
})

const NOW = 1_800_000_000_000
const items = Array.from({ length: 40 }, (_, index) =>
  makeTestBotItem(index + 1, { status: index < 20 ? 'working' : 'planned' })
)
const groups = groupBotItems(items, null, NOW, 'e0')
const itemsList = (props: Partial<ListProps>) =>
  createElement(
    TooltipProvider,
    null,
    createElement(BotItemsList, {
      bot: fixtureCos,
      groups,
      seenEventId: 'e0',
      closedTotal: 0,
      onMoreClosed: null,
      staleDays: null,
      now: NOW,
      onOpen: () => {},
      ...props
    })
  )
const rowsOf = (name: string): number =>
  screen.getByRole('list', { name }).querySelectorAll('[data-bot-item-row]').length
const press = (name: RegExp | string): void =>
  act(() => screen.getByRole('button', { name }).click())

it('leaves open and folded groups at five after going back to a search match', () => {
  const searchMatches = new Map(
    items.map((item) => [item.uid, { titleRanges: [], numberRanges: [] }])
  )
  const open = render(itemsList({ searchMatches, focusUid: groups.working[11]!.uid }))
  open.rerender(itemsList({}))
  expect(rowsOf('In progress')).toBe(5)
  open.unmount()

  const folded = render(itemsList({ searchMatches, focusUid: groups.planned[11]!.uid }))
  folded.rerender(itemsList({}))
  press(/^Planned/)
  expect(rowsOf('Planned')).toBe(5)
})

it('gives another person or filter its own open rows', () => {
  const list = render(itemsList({ listKey: botItemsListKey(botA, 'own') }))
  press('Show 8 more')
  expect(rowsOf('In progress')).toBe(13)
  list.rerender(itemsList({ listKey: botItemsListKey(botA, 'ana') }))
  expect(rowsOf('In progress')).toBe(5)
  press('Show 8 more')
  press('Show fewer')
  list.rerender(itemsList({ listKey: botItemsListKey(botA, 'own') }))
  expect(rowsOf('In progress')).toBe(13)
})
