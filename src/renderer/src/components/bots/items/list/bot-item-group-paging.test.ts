// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { groupBotItems } from '#shared/bots/bot-item-groups'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import type { BotItemStatus } from '#shared/bots/items/bot-items'
import { BotItemsList } from './BotItemsList'

afterEach(() => {
  cleanup()
  localStorage.clear()
})

const NOW = 1_800_000_000_000
const grouped = (status: BotItemStatus, count: number) =>
  groupBotItems(
    Array.from({ length: count }, (_, index) => makeTestBotItem(index + 1, { status })),
    null,
    NOW,
    'e99'
  )
// Each test's own bot: what a list remembers lasts as long as the app.
const list = (id: string, props: Partial<Parameters<typeof BotItemsList>[0]>) =>
  createElement(
    TooltipProvider,
    null,
    createElement(BotItemsList, {
      bot: { ...fixtureCos, id },
      groups: grouped('working', 30),
      seenEventId: 'e99',
      closedTotal: 0,
      onMoreClosed: null,
      staleDays: null,
      now: NOW,
      onOpen: () => {},
      ...props
    })
  )
const shows = (name: string) => [
  screen.getByRole('list', { name }).querySelectorAll('[data-bot-item-open]').length,
  ...screen.queryAllByRole('button', { name: /^Show / }).map((link) => link.textContent)
]
const press = (name: RegExp | string): void =>
  act(() => {
    const button = screen.getByRole('button', { name })
    // As a browser does; the test page's click alone moves no focus.
    button.focus()
    button.click()
  })

it.each([
  ['working', 'In progress'],
  ['needs_you', 'Needs you']
] as const)('keeps %s open after an item, until Show fewer', (status, name) => {
  const groups = grouped(status, 30)
  const first = render(list(status, { groups }))
  expect(shows(name)).toEqual([5, 'Show 25 more'])
  press('Show 25 more')
  expect(shows(name)).toEqual([30, 'Show fewer'])
  expect(document.activeElement?.textContent).toBe('Show fewer')
  first.unmount()

  const back = render(list(status, { groups, focusUid: groups[status][2]!.uid }))
  expect(shows(name)).toEqual([30, 'Show fewer'])
  back.rerender(list(status, { groups: grouped(status, 33) }))
  expect(shows(name)).toEqual([33, 'Show fewer'])
  press('Show fewer')
  expect(shows(name)).toEqual([5, 'Show 28 more'])
  back.unmount()

  render(list(status, { groups }))
  expect(shows(name)).toEqual([5, 'Show 25 more'])
})

it.each([
  ['working', 'In progress'],
  ['needs_you', 'Needs you']
] as const)('leaves %s at five after going back to a search match', (status, name) => {
  const groups = grouped(status, 30)
  const searchMatches = new Map(
    groups[status].map((item) => [item.uid, { titleRanges: [], numberRanges: [] }])
  )
  const id = `search-${status}`
  const view = render(list(id, { groups, searchMatches, focusUid: groups[status][11]!.uid }))
  view.rerender(list(id, { groups }))
  expect(shows(name)[0]).toBe(5)
})
