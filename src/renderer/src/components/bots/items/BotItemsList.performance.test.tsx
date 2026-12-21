// @vitest-environment happy-dom
// Perf contract (#45971, bot Home panel items list): a shown group mounted every row (900 rows for 10 visible
// at 600 open items), and every item update re-rendered every mounted row. Rows mounted stay near what
// the panel shows, and one changed item re-renders one row.
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { useMemo, useRef } from 'react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { Bot } from '../../../../../shared/bot-types'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import { groupBotItems } from '../../../../../shared/bots/bot-item-groups'
import { createBotItemsSearchIndex } from '../../../../../shared/bots/bot-items-search'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import { reuseEqualJson } from '../../../../../shared/reuse-equal-json'
import type { useIntlLocale } from '@/i18n/use-translate'
import type { formatShortTimeAgo } from '../../../../../shared/time-format/short-time-ago'

// Each row works out its age line once per render of its item; the activity time names the row.
const rowRenders = vi.hoisted((): { at: number[]; views: number } => ({ at: [], views: 0 }))

vi.mock('./use-bot-items', () => ({ setBotItemsStatus: vi.fn() }))
vi.mock('@/i18n/use-translate', async (importOriginal) => {
  const actual = await importOriginal<{ useIntlLocale: typeof useIntlLocale }>()
  return {
    ...actual,
    useIntlLocale: () => {
      rowRenders.views += 1
      return actual.useIntlLocale()
    }
  }
})
vi.mock('../../../../../shared/time-format/short-time-ago', async (importOriginal) => {
  const actual = await importOriginal<{ formatShortTimeAgo: typeof formatShortTimeAgo }>()
  return {
    ...actual,
    formatShortTimeAgo: (...args: Parameters<typeof actual.formatShortTimeAgo>) => {
      rowRenders.at.push(args[0])
      return actual.formatShortTimeAgo(...args)
    }
  }
})

import { BotItemsList } from './BotItemsList'

const BOT: Bot = {
  id: 'bot-a',
  name: 'Bot builder',
  hostId: 'local',
  folder: 'bot-builder',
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
const NOW = Date.parse('2026-11-20T12:00:00Z')
const OPEN = 600
const ROW_PX = 30
const PANEL_PX = 400

function Panel({
  items,
  allClear = false,
  query = ''
}: {
  items: readonly BotItem[]
  allClear?: boolean
  query?: string
}): React.JSX.Element {
  const scroller = useRef<HTMLDivElement | null>(null)
  const groups = useMemo(() => groupBotItems(items, null, NOW, 'e10'), [items])
  const runSearch = useMemo(() => createBotItemsSearchIndex(groups), [groups])
  const search = useMemo(() => (query ? runSearch(query) : null), [runSearch, query])
  return (
    <div
      ref={scroller}
      data-testid="scroller"
      data-bot-items-scroller=""
      style={{ height: PANEL_PX, overflowY: 'auto' }}
    >
      <BotItemsList
        allClear={allClear ? <div role="status" /> : null}
        bot={BOT}
        groups={search?.groups ?? groups}
        seenEventId="e10"
        closedTotal={0}
        onMoreClosed={null}
        staleDays={null}
        now={NOW}
        onOpen={() => {}}
        scroller={scroller}
        searchMatches={search?.matches ?? null}
        numberItems={items}
      />
    </div>
  )
}

/** The host's answer as the read gets it: fresh objects, newest activity first. */
function hostAnswer(changed: { number: number; title: string } | null, count = OPEN): BotItem[] {
  const items = Array.from({ length: count }, (_, index) =>
    makeTestBotItem(index + 1, { status: 'planned', lastActivityAt: NOW - (index + 1) * 1000 })
  )
  if (changed) {
    const item = items[changed.number - 1]!
    items[changed.number - 1] = { ...item, title: changed.title, lastActivityAt: NOW }
  }
  // The host lists newest activity first, so the changed item moves to the top of the answer.
  items.sort((a, b) => b.lastActivityAt - a.lastActivityAt)
  const answer: BotItem[] = JSON.parse(JSON.stringify(items))
  return answer
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] })
  vi.setSystemTime(NOW)
  // The panel's scroller shows 400 px from the top of the list.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (
    this: HTMLElement
  ) {
    return this.dataset.testid === 'scroller'
      ? new DOMRect(0, 0, 320, PANEL_PX)
      : new DOMRect(0, 0, 320, ROW_PX)
  })
})

afterEach(() => {
  cleanup()
  localStorage.clear()
  rowRenders.at = []
  rowRenders.views = 0
  vi.restoreAllMocks()
  vi.useRealTimers()
})

async function showWholePlannedGroup(items: readonly BotItem[], allClear = false) {
  const view = render(<Panel items={items} allClear={allClear} />, { wrapper: TooltipProvider })
  fireEvent.click(screen.getByRole('button', { name: /^Planned/ }))
  await act(async () => {
    fireEvent.click(screen.getByRole('button', { name: `Show ${items.length - 5} more` }))
  })
  return view
}

it('mounts about what the panel shows of a 600-row group, not every row', async () => {
  await showWholePlannedGroup(hostAnswer(null))
  const mounted = document.querySelectorAll('[data-bot-item]').length
  // 400 px of 30 px rows, plus the window's overscan on each side.
  expect(mounted).toBeGreaterThan(0)
  expect(mounted).toBeLessThanOrEqual(40)
})

// A long group renders windowed, a short one in full: both keep each row on its item. A long group's one
// Tab stop is its first row until a row is focused, so the row it passes from renders too.
it.each([
  { count: OPEN, changed: 300, renders: [NOW, NOW - 1000] },
  { count: 20, changed: 15, renders: [NOW] }
])(
  're-renders only the changed row when an update moves it to the top ($count rows)',
  async ({ count, changed, renders }) => {
    const first = hostAnswer(null, count)
    const view = await showWholePlannedGroup(first)
    rowRenders.at = []
    // The item gets a comment: the host's next answer is all-new objects, and it now sorts first.
    const next = reuseEqualJson(first, hostAnswer({ number: changed, title: 'Updated' }, count))
    view.rerender(<Panel items={next} />)
    // Only the changed item, whose activity is now, renders (and the row that was first, a second ago).
    expect(rowRenders.at).toEqual(renders)
  }
)

function mockAllClearLayout(): void {
  vi.mocked(HTMLElement.prototype.getBoundingClientRect).mockImplementation(function (
    this: HTMLElement
  ) {
    if (this.getAttribute('role') === 'grid') {
      const top = document.querySelector('[role=status]') ? 120 : 0
      const scroller = screen.getByTestId('scroller')
      return new DOMRect(0, top - scroller.scrollTop, 320, OPEN * ROW_PX)
    }
    return new DOMRect(0, 0, 320, this.dataset.testid === 'scroller' ? PANEL_PX : ROW_PX)
  })
}

function lastGridRow(): number {
  const rows = Array.from(screen.getByRole('grid').querySelectorAll('[aria-rowindex]'))
  return Number(rows.at(-1)?.getAttribute('aria-rowindex'))
}

it('keeps the expanded window aligned as the all-clear appears and disappears', async () => {
  mockAllClearLayout()
  const items = hostAnswer(null)
  const view = await showWholePlannedGroup(items)
  const initialEnd = lastGridRow()

  await act(async () => view.rerender(<Panel items={items} allClear />))
  expect(initialEnd - lastGridRow()).toBe(4)

  await act(async () => view.rerender(<Panel items={items} />))
  expect(lastGridRow()).toBe(initialEnd)
})

it.each([
  { allClear: true, rowShift: -3 },
  { allClear: false, rowShift: 5 }
])(
  'refreshes the expanded window on a hidden scroll with allClear=$allClear',
  async ({ allClear, rowShift }) => {
    mockAllClearLayout()
    const items = hostAnswer(null)
    const view = await showWholePlannedGroup(items, !allClear)
    const initialEnd = lastGridRow()
    vi.spyOn(document, 'hidden', 'get').mockReturnValue(true)

    view.rerender(<Panel items={items} allClear={allClear} />)
    expect(lastGridRow()).toBe(initialEnd)

    const scroller = screen.getByTestId('scroller')
    scroller.scrollTop = ROW_PX
    await act(async () => {
      fireEvent.scroll(scroller)
      await new Promise((resolve) => setTimeout(resolve, 0))
    })

    expect(lastGridRow()).toBe(initialEnd + rowShift)
  }
)

// Perf contract (STA-31826, Needs you search windowing): searching a large Needs you list mounted
// every matching row and re-rendered every match per keystroke. Active Needs you search now mounts
// only the viewport window and skips re-rendering rows whose highlight ranges did not change.
it('windows Needs you search rows to the viewport and skips re-renders on unchanged ranges', async () => {
  const items = Array.from({ length: 200 }, (_, index) =>
    makeTestBotItem(index + 1, {
      status: 'needs_you',
      title: `Review billing policy ${index + 1}`,
      lastActivityAt: NOW - (index + 1) * 1000
    })
  )
  const view = render(<Panel items={items} query="r" />, { wrapper: TooltipProvider })
  const mounted = document.querySelectorAll('[data-bot-item]').length
  expect(mounted).toBeGreaterThan(0)
  expect(mounted).toBeLessThanOrEqual(40)

  rowRenders.at = []
  await act(async () => view.rerender(<Panel items={items} query="re" />))
  expect(document.querySelectorAll('[data-bot-item]').length).toBeLessThanOrEqual(40)
  expect(rowRenders.at.length).toBeLessThanOrEqual(40)

  rowRenders.at = []
  await act(async () => view.rerender(<Panel items={items} query="re " />))
  expect(rowRenders.at).toEqual([])
})

// Perf contract (Items search keyboard navigation): arrowing through 1,000 search matches must not
// redraw every row — only the rows whose tabbable/mounted state changed render (2 within the window,
// 3 when crossing the drawn window edge).
it('moves through 1,000 search matches without redrawing unchanged rows', async () => {
  const items = Array.from({ length: 1000 }, (_, index) =>
    makeTestBotItem(index + 1, {
      status: 'needs_you',
      title: `Review billing policy ${index + 1}`,
      lastActivityAt: NOW - (index + 1) * 1000
    })
  )
  render(<Panel items={items} query="review" />, { wrapper: TooltipProvider })
  const firstBtn = document.querySelector<HTMLButtonElement>(
    '[data-bot-item="1"] [data-bot-item-open]'
  )!

  rowRenders.views = 0
  await act(async () => {
    firstBtn.focus()
  })
  expect(rowRenders.views).toBe(0)

  // ArrowDown within drawn rows only updates old and new tabStop (2 rows out of 1,000).
  rowRenders.views = 0
  await act(async () => {
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  })
  expect(rowRenders.views).toBe(2)
  expect(document.activeElement).toBe(
    document.querySelector('[data-bot-item="2"] [data-bot-item-open]')
  )

  rowRenders.views = 0
  await act(async () => {
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  })
  expect(rowRenders.views).toBe(2)
  expect(document.activeElement).toBe(
    document.querySelector('[data-bot-item="3"] [data-bot-item-open]')
  )

  // Stepping past the drawn window edge mounts and focuses only the next row (3 row renders).
  const drawn = Array.from(document.querySelectorAll<HTMLElement>('[data-bot-item-index]'))
  const lastDrawn = drawn.at(-1)!
  const lastDrawnIndex = Number(lastDrawn.dataset.botItemIndex)
  await act(async () => {
    lastDrawn.querySelector<HTMLElement>('[data-bot-item-open]')!.focus()
  })
  rowRenders.views = 0
  await act(async () => {
    fireEvent.keyDown(document.activeElement!, { key: 'ArrowDown' })
  })
  expect(rowRenders.views).toBe(3)
  expect(document.activeElement).toBe(
    document.querySelector(`[data-bot-item="${lastDrawnIndex + 2}"] [data-bot-item-open]`)
  )
})
