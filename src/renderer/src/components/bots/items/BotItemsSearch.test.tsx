// @vitest-environment happy-dom

import { useRef, useState } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { TooltipProvider } from '@/components/ui/tooltip'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../../../shared/bot-types'
import { BOT_ITEM_NO_FILTER, type BotItemFilter } from '../../../../../shared/bots/bot-item-groups'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotNeedsYouAsks } from '../BotNeedsYouSection'

vi.mock('./use-bot-items', () => ({
  useBotChatItems: () => ({ read: null, failed: false, retry: vi.fn(), readMore: vi.fn() }),
  readMoreBotItems: vi.fn(),
  setBotItemsStatus: vi.fn()
}))
vi.mock('../AddConnectorDialog', () => ({ manageConnectors: vi.fn() }))
vi.mock('../bot-automation-open', () => ({ openBotAutomation: vi.fn() }))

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
})

function Harness({ initialFilter = BOT_ITEM_NO_FILTER }: { initialFilter?: BotItemFilter }) {
  const [filter, setFilter] = useState<BotItemFilter>(initialFilter)
  const panelRef = useRef<HTMLDivElement | null>(null)
  const read = { items: ITEMS, counts: { done: 1 }, seenEventId: 'e0' }
  const list = useBotItemsShownList(BOT, read, filter, NOW, 'e0')
  const search = useBotItemsSearch({ groups: list.groups, panelRef, enabled: true })
  return (
    <div ref={panelRef} tabIndex={-1} onKeyDown={search.onPanelKeyDown}>
      <BotItemsSearchButton search={search} />
      {search.open ? <BotItemsSearchBar search={search} /> : null}
      <BotItemsFilterChips filter={filter} onFilter={setFilter} />
      <BotItemsSection
        bot={BOT}
        list={list}
        seenEventId="e0"
        filter={filter}
        onFilter={setFilter}
        now={NOW}
        focusUid={null}
        onOpen={() => {}}
        botRead={{ state: 'ready', retry: () => {} }}
        asks={NO_ASKS}
        offline={false}
        focusFallback={panelRef}
        search={{
          query: search.query,
          result: search.result,
          onClear: () => search.dismiss(true)
        }}
      />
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
})
