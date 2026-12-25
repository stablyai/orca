// @vitest-environment happy-dom

import { useRef, useState } from 'react'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import userEvent from '@testing-library/user-event'
import { TooltipProvider } from '@/components/ui/tooltip'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { BOT_ITEM_NO_FILTER, type BotItemFilter } from '../../../../../shared/bots/bot-item-groups'
import type { BotItem } from '../../../../../shared/bots/items/bot-items'
import { makeTestBotItem } from '../../../../../shared/bots/items/bot-item.test-fixture'
import type { BotNeedsYouAsks } from '../needs-you/BotNeedsYouSection'

vi.mock('./use-bot-items', () => ({
  useBotChatItems: () => ({ read: null, failed: false, retry: vi.fn(), readMore: vi.fn() }),
  readMoreBotItems: vi.fn(),
  setBotItemsStatus: vi.fn()
}))
vi.mock('../connectors/AddConnectorDialog', () => ({ manageConnectors: vi.fn() }))
vi.mock('../automations/bot-automation-open', () => ({ openBotAutomation: vi.fn() }))

import { BotItemsFilterChips } from './BotItemsFilter'
import { BotItemsSearchBar, BotItemsSearchButton, useBotItemsSearch } from './BotItemsSearch'
import { BotItemsSection } from './BotItemsSection'
import { useBotItemsShownList } from './use-bot-items-shown-list'

const NOW = Date.parse('2026-11-14T12:00:00Z')
const NO_ASKS: BotNeedsYouAsks = { needs: [], stoppedForSignIn: [], itemOf: () => null }
const BOT: Bot = {
  id: 'bot-harbor',
  name: 'Harbor',
  hostId: 'local',
  folder: 'harbor',
  folderWorkspaceId: 'w1',
  agent: 'codex',
  avatar: null,
  paused: false,
  permissionMode: 'ask',
  notifications: { needsPermission: true, taskComplete: true, couldNotFinish: true },
  members: [],
  slack: null,
  chatSessionId: null,
  linear: null,
  github: null,
  createdAt: 1,
  updatedAt: 1
}

const ITEMS = [
  makeTestBotItem(1000, {
    status: 'working',
    title: 'Profile slow Postgres index scan',
    lastActivityAt: NOW - 500
  }),
  ...Array.from({ length: 7 }, (_, i) =>
    makeTestBotItem(7 + i, {
      status: 'needs_you',
      title: `Approve retry backoff policy for Stripe billing webhook batch ${i + 1}`,
      lastActivityAt: NOW - (i + 1) * 1000
    })
  ),
  makeTestBotItem(411, {
    status: 'planned',
    title: 'Resume failed webhook dead-letter queue',
    lastActivityAt: NOW - 9000
  }),
  makeTestBotItem(403, {
    status: 'done',
    title: 'Verify billing webhook health-check pings',
    lastActivityAt: NOW - 10_000
  })
]

afterEach(() => {
  cleanup()
  localStorage.clear()
  vi.restoreAllMocks()
})

function Harness({
  initialFilter = BOT_ITEM_NO_FILTER,
  items = ITEMS,
  offline = false
}: {
  initialFilter?: BotItemFilter
  items?: readonly BotItem[]
  offline?: boolean
}) {
  const [filter, setFilter] = useState<BotItemFilter>(initialFilter)
  const [openedUid, setOpenedUid] = useState<string | null>(null)
  const [returnTo, setReturnTo] = useState<string | null>(null)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const read = { items: [...items], counts: { done: 1 }, seenEventId: 'e0' }
  const list = useBotItemsShownList(BOT, read, filter, NOW, 'e0')
  const openItem = (item: BotItem): void => {
    setReturnTo(null)
    setOpenedUid(item.uid)
  }
  const search = useBotItemsSearch({
    groups: list.groups,
    panelRef,
    enabled: true,
    onOpen: offline ? undefined : openItem
  })
  if (openedUid) {
    return (
      <div data-opened-uid={openedUid}>
        <button
          type="button"
          onClick={() => {
            setReturnTo(openedUid)
            setOpenedUid(null)
          }}
        >
          Back
        </button>
      </div>
    )
  }
  return (
    <div
      ref={panelRef}
      data-testid="scroller"
      data-bot-items-scroller=""
      tabIndex={-1}
      style={{ height: 400, overflowY: 'auto' }}
      onKeyDown={search.onPanelKeyDown}
    >
      <BotItemsSearchButton search={search} />
      {search.open ? <BotItemsSearchBar search={search} /> : null}
      <BotItemsFilterChips filter={filter} onFilter={setFilter} />
      <fieldset disabled={offline} className="contents">
        <BotItemsSection
          bot={BOT}
          list={list}
          seenEventId="e0"
          filter={filter}
          onFilter={setFilter}
          now={NOW}
          focusUid={returnTo}
          onOpen={openItem}
          botRead={{ state: 'ready', retry: () => {} }}
          asks={NO_ASKS}
          offline={offline}
          focusFallback={panelRef}
          scroller={panelRef}
          search={{
            query: search.query,
            result: search.result,
            enterTargetUid: search.firstMatch?.uid ?? null,
            onClear: () => search.dismiss(true)
          }}
        />
      </fieldset>
    </div>
  )
}

describe('BotItemsSearch', () => {
  it('filters across groups including closed, shows all hits without capping, keeps number width stable, and restores folds', () => {
    render(<Harness />, { wrapper: TooltipProvider })
    expect(document.querySelector('[data-bot-item="403"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole('searchbox', { name: 'Search items' })
    fireEvent.change(input, { target: { value: 'webhook' } })

    // Empty "In progress" hides; all 7 Needs you hits show (no 5-row cap / Show more); Planned & Closed open.
    expect(screen.queryByText('In progress')).toBeNull()
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull()
    expect(document.querySelectorAll('[data-bot-item]').length).toBe(9)
    expect(document.querySelector('[data-bot-item="403"]')).toBeTruthy()
    // Number column keeps widest pre-search width (#1000 = 5 chars) even when #1000 is filtered out.
    expect(
      document
        .querySelector<HTMLElement>('[style*="--bot-item-number-chars"]')
        ?.style.getPropertyValue('--bot-item-number-chars')
    ).toBe('5')

    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.querySelector('[data-bot-item="403"]')).toBeNull()
  })

  it('shows titles from the first word without front-clipping when a match starts past character 10', () => {
    render(<Harness />, { wrapper: TooltipProvider })
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search items' }), {
      target: { value: 'webhook' }
    })

    const row = document.querySelector('[data-bot-item="7"]')!
    const mark = row.querySelector('mark')!
    expect(mark.textContent).toBe('webhook')
    expect(mark.parentElement?.textContent).toBe(
      'Approve retry backoff policy for Stripe billing webhook batch 1'
    )
  })

  it('keeps the active filter intact on Esc, and X clears text while keeping the bar open and focused', () => {
    render(<Harness initialFilter={{ chatIds: null, botIds: null, needsYou: true }} />, {
      wrapper: TooltipProvider
    })

    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole('searchbox', { name: 'Search items' })
    fireEvent.change(input, { target: { value: '#7' } })

    // X clears text only, keeping the bar open, input focused, and filter intact.
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search items' }).value).toBe('')
    expect(document.activeElement).toBe(input)
    expect(screen.queryByRole('button', { name: 'Clear search' })).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove filter Needs you' })).toBeTruthy()

    // Esc closes the bar while keeping the active filter intact.
    fireEvent.change(input, { target: { value: 'webhook' } })
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove filter Needs you' })).toBeTruthy()

    // Header toggle also closes an empty open bar.
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    expect(screen.getByRole('searchbox', { name: 'Search items' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove filter Needs you' })).toBeTruthy()
  })

  it('preserves Needs you expansion state across entering and leaving search', () => {
    render(<Harness />, { wrapper: TooltipProvider })
    // Initially folded to 5 of 7 Needs you items.
    expect(screen.getByRole('button', { name: 'Show 2 more' })).toBeTruthy()

    // Entering and leaving search while folded keeps Needs you folded.
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole('searchbox', { name: 'Search items' })
    fireEvent.change(input, { target: { value: 'webhook' } })
    expect(screen.queryByRole('button', { name: 'Show 2 more' })).toBeNull()
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.getByRole('button', { name: 'Show 2 more' })).toBeTruthy()

    // Expanding Needs you survives a broad search and a zero-hit search.
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }))
    expect(screen.queryByRole('button', { name: 'Show 2 more' })).toBeNull()
    expect(document.querySelectorAll('[data-bot-item]').length).toBe(8)

    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input2 = screen.getByRole('searchbox', { name: 'Search items' })
    fireEvent.change(input2, { target: { value: 'webhook' } })
    fireEvent.change(input2, { target: { value: 'no-such-match' } })
    fireEvent.keyDown(input2, { key: 'Escape' })
    expect(screen.queryByRole('button', { name: 'Show 2 more' })).toBeNull()
    expect(document.querySelectorAll('[data-bot-item]').length).toBe(8)
  })

  it('resets Needs you expansion when folding the header or emptying outside search', () => {
    const view = render(<Harness />, { wrapper: TooltipProvider })
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }))
    expect(screen.queryByRole('button', { name: 'Show 2 more' })).toBeNull()

    // Folding and reopening the Needs you header restores the 5-row cap.
    const foldButton = screen.getByRole('button', { name: /^Needs you/ })
    fireEvent.click(foldButton)
    expect(document.querySelector('[data-bot-item="7"]')).toBeNull()
    fireEvent.click(screen.getByRole('button', { name: /^Needs you/ }))
    expect(screen.getByRole('button', { name: 'Show 2 more' })).toBeTruthy()

    // Emptying Needs you outside search and receiving a new batch also starts folded.
    fireEvent.click(screen.getByRole('button', { name: 'Show 2 more' }))
    expect(screen.queryByRole('button', { name: 'Show 2 more' })).toBeNull()
    view.rerender(<Harness items={ITEMS.filter((item) => item.status !== 'needs_you')} />)
    expect(screen.queryByRole('button', { name: /^Needs you/ })).toBeNull()
    view.rerender(<Harness items={ITEMS} />)
    expect(screen.getByRole('button', { name: 'Show 2 more' })).toBeTruthy()
  })

  it('recovers keyboard focus on row removal and live reorder in short Needs you searches', () => {
    const makeThree = (order: [number, number, number]) =>
      order.map((num, idx) =>
        makeTestBotItem(num, {
          status: 'needs_you',
          title: `Review policy ${num}`,
          lastActivityAt: NOW - (idx + 1) * 1000
        })
      )

    const initial = makeThree([1, 2, 3])
    const view = render(<Harness items={initial} />, { wrapper: TooltipProvider })
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole('searchbox', { name: 'Search items' })
    fireEvent.change(input, { target: { value: 'review' } })

    // Focus the first hit's Done button and remove it: focus moves to the next surviving row (#2).
    const done1 = document.querySelector<HTMLButtonElement>(
      '[data-bot-item="1"] button[aria-label="Done"]'
    )!
    done1.focus()
    expect(document.activeElement).toBe(done1)
    view.rerender(<Harness items={initial.slice(1)} />)
    const open2 = document.querySelector<HTMLButtonElement>(
      '[data-bot-item="2"] [data-bot-item-open]'
    )!
    expect(document.activeElement).toBe(open2)

    // Focus the last hit's Done button (#3) and remove it: focus falls back to the preceding row (#2).
    const done3 = document.querySelector<HTMLButtonElement>(
      '[data-bot-item="3"] button[aria-label="Done"]'
    )!
    done3.focus()
    view.rerender(<Harness items={[initial[1]!]} />)
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="2"] [data-bot-item-open]')
    )

    // Escape still closes search because focus stayed inside the panel.
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('searchbox')).toBeNull()

    // Live reorder moves row #1's DOM node: focus is restored to the exact moved Done button.
    view.rerender(<Harness items={initial} />)
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search items' }), {
      target: { value: 'review' }
    })
    const done1Again = document.querySelector<HTMLButtonElement>(
      '[data-bot-item="1"] button[aria-label="Done"]'
    )!
    done1Again.focus()
    view.rerender(<Harness items={makeThree([2, 1, 3])} />)
    expect(document.activeElement).toBe(done1Again)

    // Simultaneous removal of a preceding row and the focused row picks the first surviving successor.
    const four = [1, 2, 3, 4].map((num, idx) =>
      makeTestBotItem(num, {
        status: 'needs_you',
        title: `Review policy ${num}`,
        lastActivityAt: NOW - (idx + 1) * 1000
      })
    )
    view.rerender(<Harness items={four} />)
    const done2 = document.querySelector<HTMLButtonElement>(
      '[data-bot-item="2"] button[aria-label="Done"]'
    )!
    done2.focus()
    view.rerender(<Harness items={four.slice(2)} />)
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="3"] [data-bot-item-open]')
    )

    // Focus already dropped to the page before removal is not stolen back into the list.
    document.querySelector<HTMLButtonElement>('[data-bot-item="3"] [data-bot-item-open]')!.blur()
    expect(document.activeElement).toBe(document.body)
    view.rerender(<Harness items={makeThree([1, 3, 4]).slice(0, 2)} />)
    expect(document.activeElement).toBe(document.body)
  })

  it('leaves non-search plain lists unchanged and prevents cross-group focus stealing after null-target blur', async () => {
    const working = [10, 11, 12].map((num, idx) =>
      makeTestBotItem(num, {
        status: 'working',
        title: `Review worker task ${num}`,
        lastActivityAt: NOW - (idx + 1) * 1000
      })
    )
    const view = render(<Harness items={working} />, { wrapper: TooltipProvider })

    // Outside search, completing a focused Working row in a plain list leaves focus to the browser.
    const workingDone10 = document.querySelector<HTMLButtonElement>(
      '[data-bot-item="10"] button[aria-label="Done"]'
    )!
    workingDone10.focus()
    expect(document.activeElement).toBe(workingDone10)
    view.rerender(<Harness items={working.slice(1)} />)
    expect(document.activeElement).toBe(document.body)

    // Cross-group null-target blur: Needs you must not steal focus when a later group removes its focused row.
    const mixed = [
      makeTestBotItem(1, {
        status: 'needs_you',
        title: 'Review need 1',
        lastActivityAt: NOW - 100
      }),
      makeTestBotItem(2, {
        status: 'needs_you',
        title: 'Review need 2',
        lastActivityAt: NOW - 200
      }),
      ...working
    ]
    view.rerender(<Harness items={mixed} />)
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    fireEvent.change(screen.getByRole('searchbox', { name: 'Search items' }), {
      target: { value: 'review' }
    })

    const needDone1 = document.querySelector<HTMLButtonElement>(
      '[data-bot-item="1"] button[aria-label="Done"]'
    )!
    needDone1.focus()
    // Simulate clicking nonfocusable blank space (blur with null relatedTarget), then immediately
    // focusing and completing a row in In progress before the post-blur timer runs.
    needDone1.blur()
    expect(document.activeElement).toBe(document.body)
    const searchWorkingDone10 = document.querySelector<HTMLButtonElement>(
      '[data-bot-item="10"] button[aria-label="Done"]'
    )!
    searchWorkingDone10.focus()
    view.rerender(<Harness items={mixed.filter((item) => item.number !== 10)} />)
    expect(document.activeElement).not.toBe(needDone1)
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="11"] [data-bot-item-open]')
    )

    // After a null-target blur settles, the stale held control is cleared.
    needDone1.focus()
    needDone1.blur()
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 0))
    })
    expect(document.activeElement).toBe(document.body)
  })

  it('keeps a deep Back search hit visible after clearing the search', async () => {
    const ten = Array.from({ length: 10 }, (_, i) =>
      makeTestBotItem(i + 1, {
        status: 'needs_you',
        title: `Review billing item ${i + 1}`,
        lastActivityAt: NOW - (i + 1) * 1000
      })
    )
    render(<Harness items={ten} />, { wrapper: TooltipProvider })
    expect(document.querySelector('[data-bot-item="8"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole('searchbox', { name: 'Search items' })
    fireEvent.change(input, { target: { value: 'review' } })

    fireEvent.click(document.querySelector('[data-bot-item="8"] [data-bot-item-open]')!)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="8"] [data-bot-item-open]')
    )

    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(document.querySelector('[data-bot-item="8"]')).toBeTruthy()
    expect(screen.queryByRole('button', { name: /^Show \d+ more$/ })).toBeNull()
  })

  it('windows large Needs you searches while keeping every hit reachable by scroll, keyboard, offline and Back', async () => {
    const ROW_PX = 30
    const PANEL_PX = 400
    const many = Array.from({ length: 120 }, (_, i) =>
      makeTestBotItem(i + 1, {
        status: 'needs_you',
        title: `Review billing webhook policy batch ${i + 1}`,
        lastActivityAt: NOW - (i + 1) * 1000
      })
    )
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const scroller = document.querySelector<HTMLElement>('[data-testid="scroller"]')
      if (this === scroller) {
        return new DOMRect(0, 0, 320, PANEL_PX)
      }
      if (this.getAttribute('role') === 'grid') {
        return new DOMRect(0, -(scroller?.scrollTop ?? 0), 320, many.length * ROW_PX)
      }
      return new DOMRect(0, 0, 320, ROW_PX)
    })

    const view = render(<Harness items={many} />, { wrapper: TooltipProvider })
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole('searchbox', { name: 'Search items' })
    await act(async () => {
      fireEvent.change(input, { target: { value: 'review' } })
    })

    const grid = screen.getByRole('grid', { name: 'Needs you' })
    expect(grid.getAttribute('aria-rowcount')).toBe('120')
    expect(document.querySelectorAll('[data-bot-item]').length).toBeLessThanOrEqual(40)
    expect(document.querySelector('[data-bot-item="1"] mark')?.textContent).toBe('Review')

    // End key reaches and focuses the 120th hit even though it was not initially mounted.
    const firstButton = document.querySelector<HTMLButtonElement>(
      '[data-bot-item="1"] [data-bot-item-open]'
    )!
    firstButton.focus()
    await act(async () => {
      fireEvent.keyDown(firstButton, { key: 'End' })
    })
    expect(document.querySelector('[data-bot-item="120"]')).toBeTruthy()
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="120"] [data-bot-item-open]')
    )

    // Scrolling reaches a middle hit.
    const scroller = screen.getByTestId('scroller')
    scroller.scrollTop = 60 * ROW_PX
    await act(async () => {
      fireEvent.scroll(scroller)
      await new Promise((resolve) => requestAnimationFrame(resolve))
    })
    expect(document.querySelector('[data-bot-item="65"]')).toBeTruthy()

    // Offline wraps the list in a disabled fieldset and lets the grid row itself take keyboard focus.
    view.rerender(<Harness items={many} offline />)
    const row65 = document.querySelector<HTMLElement>('[data-bot-item-index="64"]')!
    expect(row65.closest('fieldset[disabled]')).toBeTruthy()
    expect(row65.getAttribute('tabindex')).toBe('-1')
    row65.focus()
    expect(document.activeElement).toBe(row65)
    await act(async () => {
      fireEvent.keyDown(row65, { key: 'ArrowDown' })
    })
    expect(document.activeElement).toBe(document.querySelector('[data-bot-item-index="65"]'))

    // Opening a distant search hit and returning via Back mounts and focuses that row.
    view.rerender(<Harness items={many} />)
    fireEvent.click(document.querySelector('[data-bot-item="65"] [data-bot-item-open]')!)
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    })
    expect(document.querySelector('[data-bot-item="65"]')).toBeTruthy()
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="65"] [data-bot-item-open]')
    )
  })

  it('opens the current first match on Enter from the field, follows live updates, and restores query and focus on Back', async () => {
    const view = render(<Harness />, { wrapper: TooltipProvider })
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search items' })
    fireEvent.change(input, { target: { value: 'webhook' } })

    // Live update prepends a newer match (#1001): Enter opens #1001, never stale #7.
    const newer = makeTestBotItem(1001, {
      status: 'needs_you',
      title: 'Triage urgent Stripe webhook spike',
      lastActivityAt: NOW - 100
    })
    view.rerender(<Harness items={[newer, ...ITEMS]} />)

    fireEvent.keyDown(input, { key: 'Enter' })
    expect(document.querySelector('[data-opened-uid]')?.getAttribute('data-opened-uid')).toBe(
      newer.uid
    )

    // Back returns to the filtered results with the query kept and focus on the opened row.
    await act(async () => {
      fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    })
    expect(screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search items' }).value).toBe(
      'webhook'
    )
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="1001"] [data-bot-item-open]')
    )
  })

  it('recovers focus when a picked search result finishes and moves to another group so arrows keep working', () => {
    const items = [
      makeTestBotItem(11, {
        status: 'working',
        title: 'Audit webhook retries',
        lastActivityAt: NOW - 100
      }),
      makeTestBotItem(12, {
        status: 'working',
        title: 'Fix webhook timeout',
        lastActivityAt: NOW - 200
      }),
      makeTestBotItem(31, {
        status: 'done',
        title: 'Ship webhook metrics',
        lastActivityAt: NOW - 400
      })
    ]
    const view = render(<Harness items={items} />, { wrapper: TooltipProvider })
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search items' })
    fireEvent.change(input, { target: { value: 'webhook' } })
    input.focus()

    // Pick #11 with ArrowDown, then finish #11 so it moves from In progress into Closed.
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="11"] [data-bot-item-open]')
    )
    const finished = items.map((item) =>
      item.number === 11
        ? { ...item, status: 'done' as const, closedAt: NOW, lastActivityAt: NOW }
        : item
    )
    view.rerender(<Harness items={finished} />)

    // Focus recovers to #12 in In progress, and ArrowDown keeps stepping into Closed.
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="12"] [data-bot-item-open]')
    )
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="11"] [data-bot-item-open]')
    )
  })

  it('returns focus to the search box when the only match in a group finishes and empties its group', () => {
    const items = [
      makeTestBotItem(11, {
        status: 'working',
        title: 'Audit webhook retries',
        lastActivityAt: NOW - 100
      }),
      makeTestBotItem(31, {
        status: 'done',
        title: 'Ship webhook metrics',
        lastActivityAt: NOW - 400
      })
    ]
    const view = render(<Harness items={items} />, { wrapper: TooltipProvider })
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search items' })
    fireEvent.change(input, { target: { value: 'webhook' } })
    input.focus()

    // Focus the only match in In progress (#11), then finish it so In progress empties.
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="11"] [data-bot-item-open]')
    )
    const finished = items.map((item) =>
      item.number === 11
        ? { ...item, status: 'done' as const, closedAt: NOW, lastActivityAt: NOW }
        : item
    )
    view.rerender(<Harness items={finished} />)

    // Focus returns to the search box (not another group), so arrows and Escape keep working.
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('webhook')
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="11"] [data-bot-item-open]')
    )
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' })
    expect(screen.queryByRole('searchbox')).toBeNull()
  })

  it('steps Down/Up across status groups, returns Up to the search field with text kept, and opens focused row on Enter', async () => {
    const user = userEvent.setup()
    const items = [
      makeTestBotItem(11, {
        status: 'working',
        title: 'Audit webhook retries',
        lastActivityAt: NOW - 100
      }),
      makeTestBotItem(12, {
        status: 'working',
        title: 'Fix webhook timeout',
        lastActivityAt: NOW - 200
      }),
      makeTestBotItem(31, {
        status: 'done',
        title: 'Ship webhook metrics',
        lastActivityAt: NOW - 400
      })
    ]

    render(<Harness items={items} />, { wrapper: TooltipProvider })
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search items' })
    fireEvent.change(input, { target: { value: 'webhook' } })
    input.focus()

    // Down from field -> first row (#11), Up -> back to field with text kept.
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="11"] [data-bot-item-open]')
    )
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(input)
    expect(input.value).toBe('webhook')

    // Down across In progress (#11 -> #12) and across the Closed heading to #31; Down at end stays put.
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="12"] [data-bot-item-open]')
    )
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="31"] [data-bot-item-open]')
    )
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="31"] [data-bot-item-open]')
    )

    // Up crosses back from Closed (#31) into In progress (#12), then Enter opens #12.
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="12"] [data-bot-item-open]')
    )
    await user.keyboard('{Enter}')
    expect(document.querySelector('[data-opened-uid]')?.getAttribute('data-opened-uid')).toBe(
      items[1]!.uid
    )
  })

  it('draws and focuses past the window edge and crosses between a long windowed group and the next group', async () => {
    const ROW_PX = 30
    const PANEL_PX = 400
    const many = [
      ...Array.from({ length: 120 }, (_, i) =>
        makeTestBotItem(i + 1, {
          status: 'needs_you',
          title: `Review billing webhook batch ${i + 1}`,
          lastActivityAt: NOW - (i + 1) * 1000
        })
      ),
      makeTestBotItem(501, {
        status: 'done',
        title: 'Review billing webhook archive',
        lastActivityAt: NOW - 500_000
      })
    ]
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
      this: HTMLElement
    ) {
      const scroller = document.querySelector<HTMLElement>('[data-testid="scroller"]')
      if (this === scroller) {
        return new DOMRect(0, 0, 320, PANEL_PX)
      }
      if (this.getAttribute('role') === 'grid') {
        return new DOMRect(0, -(scroller?.scrollTop ?? 0), 320, 120 * ROW_PX)
      }
      return new DOMRect(0, 0, 320, ROW_PX)
    })

    render(<Harness items={many} />, { wrapper: TooltipProvider })
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search items' })
    await act(async () => {
      fireEvent.change(input, { target: { value: 'review' } })
    })

    // Down from field focuses the first windowed hit.
    input.focus()
    await act(async () => {
      fireEvent.keyDown(input, { key: 'ArrowDown' })
    })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="1"] [data-bot-item-open]')
    )

    // Step past the drawn window edge: the next row mounts and takes focus without losing it.
    const drawn = Array.from(
      document.querySelectorAll<HTMLElement>('[role="grid"] [data-bot-item-index]')
    )
    const lastDrawnIndex = Number(drawn.at(-1)!.dataset.botItemIndex)
    expect(document.querySelector(`[data-bot-item="${lastDrawnIndex + 2}"]`)).toBeNull()
    drawn.at(-1)!.querySelector<HTMLElement>('[data-bot-item-open]')!.focus()
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    })
    expect(document.activeElement).toBe(
      document.querySelector(`[data-bot-item="${lastDrawnIndex + 2}"] [data-bot-item-open]`)
    )

    // From the last row of the long group (#120), Down crosses into Closed (#501); Up returns to #120.
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: 'End' })
    })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="120"] [data-bot-item-open]')
    )
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="501"] [data-bot-item-open]')
    )
    await act(async () => {
      fireEvent.keyDown(document.activeElement!, { key: 'ArrowUp' })
    })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="120"] [data-bot-item-open]')
    )
  })

  it('ignores IME keys, handles no matches safely, and leaves non-search and menu/modified arrows untouched', async () => {
    const user = userEvent.setup()
    render(<Harness />, { wrapper: TooltipProvider })

    // Outside search: ArrowDown on a short group's row does not move focus.
    const workingBtn = document.querySelector<HTMLButtonElement>(
      '[data-bot-item="1000"] [data-bot-item-open]'
    )!
    workingBtn.focus()
    fireEvent.keyDown(workingBtn, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(workingBtn)

    // Open search with empty query: ArrowDown and Enter do nothing.
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search items' })
    input.focus()
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(document.querySelector('[data-opened-uid]')).toBeNull()

    // No matches: ArrowDown stays in input, Enter opens nothing.
    fireEvent.change(input, { target: { value: 'no-such-match' } })
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(input)
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(document.querySelector('[data-opened-uid]')).toBeNull()

    // IME composition (isComposing and keyCode 229) is ignored in the field and on result rows.
    fireEvent.change(input, { target: { value: 'webhook' } })
    fireEvent.keyDown(input, { key: 'ArrowDown', isComposing: true })
    expect(document.activeElement).toBe(input)
    fireEvent.keyDown(input, { key: 'Enter', isComposing: true })
    expect(document.querySelector('[data-opened-uid]')).toBeNull()
    fireEvent.keyDown(input, { key: 'Enter', keyCode: 229 })
    expect(document.querySelector('[data-opened-uid]')).toBeNull()

    // Modified arrows (e.g. Cmd/Ctrl+ArrowDown used by quick reply) and IME on rows are ignored.
    fireEvent.keyDown(input, { key: 'ArrowDown' })
    const row7Btn = document.querySelector<HTMLButtonElement>(
      '[data-bot-item="7"] [data-bot-item-open]'
    )!
    expect(document.activeElement).toBe(row7Btn)
    fireEvent.keyDown(row7Btn, { key: 'ArrowDown', isComposing: true })
    expect(document.activeElement).toBe(row7Btn)
    fireEvent.keyDown(row7Btn, { key: 'ArrowDown', metaKey: true })
    expect(document.activeElement).toBe(row7Btn)
    fireEvent.keyDown(row7Btn, { key: 'ArrowDown', ctrlKey: true })
    expect(document.activeElement).toBe(row7Btn)

    // Inside a row's menu (portaled role="menu"): ArrowDown does not move to the next item row.
    const snoozeBtn = document.querySelector<HTMLButtonElement>(
      '[data-bot-item="7"] button[aria-label="Snooze"]'
    )!
    await user.click(snoozeBtn)
    const [menuItem] = await screen.findAllByRole('menuitem')
    menuItem!.focus()
    fireEvent.keyDown(menuItem!, { key: 'ArrowDown' })
    expect(document.activeElement).not.toBe(
      document.querySelector('[data-bot-item="8"] [data-bot-item-open]')
    )
  })

  it('steps through short offline search groups via row wrappers without skipping them', () => {
    render(<Harness offline />, { wrapper: TooltipProvider })
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole<HTMLInputElement>('searchbox', { name: 'Search items' })
    fireEvent.change(input, { target: { value: 'webhook' } })
    input.focus()

    fireEvent.keyDown(input, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="7"]')?.closest('[data-bot-item-row]')
    )
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
    expect(document.activeElement).toBe(
      document.querySelector('[data-bot-item="8"]')?.closest('[data-bot-item-row]')
    )
    fireEvent.keyDown(input, { key: 'Enter' })
    expect(document.querySelector('[data-opened-uid]')).toBeNull()
  })
})
