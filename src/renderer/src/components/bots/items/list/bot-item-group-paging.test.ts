// @vitest-environment happy-dom
import { createElement } from 'react'
import { act, cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { fixtureCos } from '@/component-fixtures/fixture-bot-panel'
import { groupBotItems } from '#shared/bots/bot-item-groups'
import { makeTestBotItem } from '#shared/bots/items/bot-item.test-fixture'
import type { BotLiveWorkingRow } from '#shared/bots/items/bot-item-live-working'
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
] as const)(
  'does not remember %s as open when only going back showed a sixth row',
  (status, name) => {
    const groups = grouped(status, 30)
    const back = render(list(`back-${status}`, { groups, focusUid: groups[status][5]!.uid }))
    expect(shows(name)[0]).toBeGreaterThan(5)
    back.unmount()

    render(list(`back-${status}`, { groups }))
    expect(shows(name)).toEqual([5, 'Show 25 more'])
  }
)

it('remembers each list on its own', () => {
  const view = render(list('lists', { listKey: 'mine' }))
  press('Show 25 more')
  view.rerender(list('lists', { listKey: 'theirs' }))
  expect(shows('In progress')).toEqual([5, 'Show 25 more'])
  view.rerender(list('lists', { listKey: 'mine' }))
  expect(shows('In progress')).toEqual([30, 'Show fewer'])
  view.unmount()

  render(list('lists', { listKey: 'theirs' }))
  expect(shows('In progress')).toEqual([5, 'Show 25 more'])
})

it('restores focus to the same live working control after a live-row reorder drops focus to document.body', () => {
  const rowA: BotLiveWorkingRow = {
    key: 'live:local\u0000live-reorder:chat:s-a',
    kind: 'chat',
    hostId: 'local',
    botId: 'live-reorder',
    botName: 'CoS',
    agent: 'codex',
    title: 'Alpha task',
    sessionId: 's-a',
    startedAt: NOW - 10_000,
    target: { kind: 'session', botId: 'live-reorder', sessionId: 's-a' }
  }
  const rowB: BotLiveWorkingRow = {
    key: 'live:local\u0000live-reorder:chat:s-b',
    kind: 'chat',
    hostId: 'local',
    botId: 'live-reorder',
    botName: 'CoS',
    agent: 'codex',
    title: 'Beta task',
    sessionId: 's-b',
    startedAt: NOW - 20_000,
    target: { kind: 'session', botId: 'live-reorder', sessionId: 's-b' }
  }
  const emptyGroups = grouped('working', 0)
  const view = render(
    list('live-reorder', {
      groups: emptyGroups,
      searchMatches: new Map(),
      liveWorking: [rowA, rowB],
      onOpenLiveWorking: () => {}
    })
  )

  const liveList = screen.getByRole('list', { name: 'In progress' })
  const alphaButton = screen.getByRole('button', { name: /Alpha task/ })
  act(() => {
    alphaButton.focus()
  })
  expect(document.activeElement).toBe(alphaButton)

  // Mirror a reorder focus drop reaching layout effects (intercept both insertBefore and appendChild,
  // and ignore React's own no-arg resetAfterCommit focus() so the hook's recovery branch is exercised).
  let focusDrops = 0
  let dropPendingRecovery = false
  const origFocus = alphaButton.focus.bind(alphaButton)
  alphaButton.focus = ((options?: FocusOptions): void => {
    if (dropPendingRecovery && options?.preventScroll !== true) {
      return
    }
    dropPendingRecovery = false
    origFocus(options)
  }) as typeof alphaButton.focus
  const dropFocusOnMove = (): void => {
    if (
      document.activeElement instanceof HTMLElement &&
      liveList.contains(document.activeElement)
    ) {
      document.activeElement.blur()
      focusDrops++
      dropPendingRecovery = true
    }
  }
  const origInsertBefore = liveList.insertBefore.bind(liveList)
  liveList.insertBefore = (<T extends Node>(node: T, child: Node | null): T => {
    dropFocusOnMove()
    return origInsertBefore(node, child)
  }) as typeof liveList.insertBefore
  const origAppendChild = liveList.appendChild.bind(liveList)
  liveList.appendChild = (<T extends Node>(node: T): T => {
    dropFocusOnMove()
    return origAppendChild(node)
  }) as typeof liveList.appendChild

  view.rerender(
    list('live-reorder', {
      groups: emptyGroups,
      searchMatches: new Map(),
      liveWorking: [rowB, rowA],
      onOpenLiveWorking: () => {}
    })
  )

  expect(focusDrops).toBeGreaterThan(0)
  expect(document.activeElement).toBe(alphaButton)
  expect(alphaButton.closest<HTMLElement>('[data-bot-live-index]')?.dataset.botLiveIndex).toBe('1')
})

it('recovers keyboard focus outside search when a focused live working row disappears', () => {
  const rowA: BotLiveWorkingRow = {
    key: 'live:local\u0000live-remove:chat:s-a',
    kind: 'chat',
    hostId: 'local',
    botId: 'live-remove',
    botName: 'CoS',
    agent: 'codex',
    title: 'Alpha task',
    sessionId: 's-a',
    startedAt: NOW - 10_000,
    target: { kind: 'session', botId: 'live-remove', sessionId: 's-a' }
  }
  const rowB: BotLiveWorkingRow = {
    key: 'live:local\u0000live-remove:chat:s-b',
    kind: 'chat',
    hostId: 'local',
    botId: 'live-remove',
    botName: 'CoS',
    agent: 'codex',
    title: 'Beta task',
    sessionId: 's-b',
    startedAt: NOW - 20_000,
    target: { kind: 'session', botId: 'live-remove', sessionId: 's-b' }
  }
  const emptyGroups = grouped('working', 0)
  const fallback = document.createElement('div')
  fallback.tabIndex = -1
  document.body.appendChild(fallback)
  const outsideButton = document.createElement('button')
  outsideButton.textContent = 'Outside control'
  document.body.appendChild(outsideButton)

  try {
    const focusFallback = { current: fallback }
    // 1. Two live rows -> focused first live row leaves -> focus moves to surviving live row.
    const view = render(
      list('live-remove', {
        groups: emptyGroups,
        liveWorking: [rowA, rowB],
        focusFallback,
        onOpenLiveWorking: () => {}
      })
    )
    const alphaButton = screen.getByRole('button', { name: /Alpha task/ })
    act(() => {
      alphaButton.focus()
    })
    expect(document.activeElement).toBe(alphaButton)

    view.rerender(
      list('live-remove', {
        groups: emptyGroups,
        liveWorking: [rowB],
        focusFallback,
        onOpenLiveWorking: () => {}
      })
    )
    const betaButton = screen.getByRole('button', { name: /Beta task/ })
    expect(document.activeElement).toBe(betaButton)

    // 2. Last live row replaced by matching persisted working item -> focus moves to that item row.
    const matchingGroups = grouped('working', 1)
    view.rerender(
      list('live-remove', {
        groups: matchingGroups,
        liveWorking: [],
        focusFallback,
        onOpenLiveWorking: () => {}
      })
    )
    const persistedOpen = screen
      .getByRole('list', { name: 'In progress' })
      .querySelector<HTMLElement>('[data-bot-item-open]')
    expect(persistedOpen).not.toBeNull()
    expect(document.activeElement).toBe(persistedOpen)

    // 3. Last live row finishes and In progress empties -> focus moves to panel fallback, not body.
    view.rerender(
      list('live-remove', {
        groups: emptyGroups,
        liveWorking: [rowA],
        focusFallback,
        onOpenLiveWorking: () => {}
      })
    )
    const alphaAgain = screen.getByRole('button', { name: /Alpha task/ })
    act(() => {
      alphaAgain.focus()
    })
    expect(document.activeElement).toBe(alphaAgain)

    view.rerender(
      list('live-remove', {
        groups: emptyGroups,
        liveWorking: [],
        focusFallback,
        onOpenLiveWorking: () => {}
      })
    )
    expect(document.activeElement).toBe(fallback)

    // 4. Intentional focus move outside the list is preserved when the live row later disappears.
    view.rerender(
      list('live-remove', {
        groups: emptyGroups,
        liveWorking: [rowA],
        focusFallback,
        onOpenLiveWorking: () => {}
      })
    )
    const alphaThird = screen.getByRole('button', { name: /Alpha task/ })
    act(() => {
      alphaThird.focus()
      outsideButton.focus()
    })
    expect(document.activeElement).toBe(outsideButton)

    view.rerender(
      list('live-remove', {
        groups: emptyGroups,
        liveWorking: [],
        focusFallback,
        onOpenLiveWorking: () => {}
      })
    )
    expect(document.activeElement).toBe(outsideButton)
  } finally {
    fallback.remove()
    outsideButton.remove()
  }
})
