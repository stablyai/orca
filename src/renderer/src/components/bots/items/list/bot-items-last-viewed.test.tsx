// @vitest-environment happy-dom
import { useState } from 'react'
import { act, cleanup, fireEvent, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { groupBotItems } from '#shared/bots/bot-item-groups'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import { BotItemsList } from './BotItemsList'
import { useBotItemsLastViewed } from './use-bot-items-last-viewed'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const NOW = 1_800_000_000_000
const items = Array.from({ length: 4 }, (_, index) =>
  makeTestBotItem(index + 1, { status: 'working' })
)
const groups = groupBotItems(items, null, NOW, 'e99')
// Each test's own bot: what a list remembers lasts as long as the app.
const list = (id: string, props: Partial<Parameters<typeof BotItemsList>[0]>) => (
  <TooltipProvider>
    <BotItemsList
      bot={{ ...fixtureCos, id }}
      groups={groups}
      seenEventId="e99"
      closedTotal={0}
      onMoreClosed={null}
      staleDays={null}
      now={NOW}
      onOpen={() => {}}
      {...props}
    />
  </TooltipProvider>
)
const marked = () => document.querySelectorAll('[data-bot-item-last-viewed]')
const openRows = () =>
  screen
    .getByRole('list', { name: 'In progress' })
    .querySelectorAll<HTMLElement>('[data-bot-item-open]')

it('marks only the last viewed row and describes it as last viewed', () => {
  const viewed = groups.working[1]!
  render(list('marks', { lastViewedUid: viewed.uid }))
  const rows = marked()
  expect(rows).toHaveLength(1)
  expect(rows[0]!.getAttribute('data-bot-item')).toBe(String(viewed.number))
  const open = rows[0]!.querySelector('[data-bot-item-open]')!
  const described = open.getAttribute('aria-describedby')?.split(' ') ?? []
  expect(described.map((id) => document.getElementById(id)?.textContent)).toContain('Last viewed')
})

it('moves the mark to the item opened next', () => {
  function Host(): React.JSX.Element {
    const [viewed, setViewed] = useState<string | null>(null)
    const { lastViewedUid, clearLastViewed } = useBotItemsLastViewed('moves', viewed)
    return list('moves', {
      lastViewedUid,
      onClearLastViewed: clearLastViewed,
      onOpen: (item) => setViewed(item.uid)
    })
  }
  render(<Host />)
  expect(marked()).toHaveLength(0)
  const numberOf = (row: HTMLElement): string | null =>
    row.closest('[data-bot-item]')!.getAttribute('data-bot-item')
  const first = openRows()[0]!
  const firstNumber = numberOf(first)
  act(() => first.click())
  expect(marked()).toHaveLength(1)
  expect(marked()[0]!.getAttribute('data-bot-item')).toBe(firstNumber)
  const next = openRows()[2]!
  const nextNumber = numberOf(next)
  expect(nextNumber).not.toBe(firstNumber)
  act(() => next.click())
  expect(marked()).toHaveLength(1)
  expect(marked()[0]!.getAttribute('data-bot-item')).toBe(nextNumber)
})

it('clears the mark on Escape', () => {
  function Host(): React.JSX.Element {
    const { lastViewedUid, clearLastViewed } = useBotItemsLastViewed('escape', items[1]!.uid)
    return list('escape', { lastViewedUid, onClearLastViewed: clearLastViewed })
  }
  render(<Host />)
  expect(marked()).toHaveLength(1)
  const row = marked()[0]!.querySelector<HTMLElement>('[data-bot-item-open]')!
  act(() => {
    row.focus()
    fireEvent.keyDown(row, { key: 'Escape' })
  })
  expect(marked()).toHaveLength(0)
})

it('remembers each list on its own across a remount', () => {
  const first = renderHook(({ uid }) => useBotItemsLastViewed('remember', uid), {
    initialProps: { uid: null as string | null }
  })
  expect(first.result.current.lastViewedUid).toBeNull()
  first.rerender({ uid: 'uid-1' })
  expect(first.result.current.lastViewedUid).toBe('uid-1')
  // Back closes the item: the mark stays on it.
  first.rerender({ uid: null })
  expect(first.result.current.lastViewedUid).toBe('uid-1')
  first.unmount()

  const again = renderHook(() => useBotItemsLastViewed('remember', null))
  expect(again.result.current.lastViewedUid).toBe('uid-1')
  const other = renderHook(() => useBotItemsLastViewed('other', null))
  expect(other.result.current.lastViewedUid).toBeNull()
  act(() => again.result.current.clearLastViewed())
  expect(again.result.current.lastViewedUid).toBeNull()
  again.unmount()
  other.unmount()

  const cleared = renderHook(() => useBotItemsLastViewed('remember', null))
  expect(cleared.result.current.lastViewedUid).toBeNull()
})
