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
  makeTestBotItem(432, {
    status: 'needs_you',
    title: 'Approve retry backoff policy for Stripe billing webhook deliveries after 5xx',
    lastActivityAt: NOW - 1000
  }),
  makeTestBotItem(420, {
    status: 'working',
    title: 'Profile slow Postgres index scan',
    lastActivityAt: NOW - 2000
  }),
  makeTestBotItem(411, {
    status: 'planned',
    title: 'Resume failed webhook dead-letter queue',
    lastActivityAt: NOW - 3000
  }),
  makeTestBotItem(403, {
    status: 'done',
    title: 'Verify billing webhook health-check pings',
    lastActivityAt: NOW - 4000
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
        search={{ query: search.query, result: search.result, onClear: search.clearQuery }}
      />
    </div>
  )
}

describe('BotItemsSearch', () => {
  it('hides empty groups, opens folded and closed groups with hits, highlights matches, and restores folds', () => {
    render(<Harness />, { wrapper: TooltipProvider })

    // Planned and Closed start folded so their items are not rendered yet.
    expect(screen.getByRole('button', { name: /Planned/ }).getAttribute('aria-expanded')).toBe(
      'false'
    )
    expect(screen.getByRole('button', { name: /Closed/ }).getAttribute('aria-expanded')).toBe(
      'false'
    )
    expect(document.querySelector('[data-bot-item="403"]')).toBeNull()

    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole('searchbox', { name: 'Search items' })
    fireEvent.change(input, { target: { value: 'webhook' } })

    // Empty "In progress" hides; Needs you, Planned, and Closed stay open with updated counts.
    expect(screen.queryByText('In progress')).toBeNull()
    expect(document.querySelector('[data-bot-item="432"]')).toBeTruthy()
    expect(document.querySelector('[data-bot-item="411"]')).toBeTruthy()
    expect(document.querySelector('[data-bot-item="403"]')).toBeTruthy()
    expect(document.querySelectorAll('mark').length).toBe(3)
    expect(document.querySelector('[data-bot-item="432"]')?.textContent).toContain(
      '…billing webhook'
    )

    // No matches renders quiet empty state with Clear search.
    fireEvent.change(input, { target: { value: 'kubernetes' } })
    expect(screen.getByRole('status').textContent).toContain('No items match “kubernetes”.')

    // Esc closes search and restores folded groups back to collapsed.
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.getByRole('button', { name: /Planned/ }).getAttribute('aria-expanded')).toBe(
      'false'
    )
    expect(screen.getByRole('button', { name: /Closed/ }).getAttribute('aria-expanded')).toBe(
      'false'
    )
    expect(document.querySelector('[data-bot-item="403"]')).toBeNull()
  })

  it('keeps the active filter intact when closing with Esc or the clear button', () => {
    render(<Harness initialFilter={{ chatIds: null, botIds: null, needsYou: true }} />, {
      wrapper: TooltipProvider
    })

    expect(screen.getByText('Needs you', { selector: 'span' })).toBeTruthy()
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const input = screen.getByRole('searchbox', { name: 'Search items' })
    fireEvent.change(input, { target: { value: 'webhook' } })

    // Esc clears and closes search while keeping Needs you filter chip.
    fireEvent.keyDown(input, { key: 'Escape' })
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove filter Needs you' })).toBeTruthy()

    // Reopen and close via the × button: filter stays intact.
    fireEvent.click(screen.getByRole('button', { name: 'Search items' }))
    const reopened = screen.getByRole('searchbox', { name: 'Search items' })
    fireEvent.change(reopened, { target: { value: '432' } })
    fireEvent.click(screen.getByRole('button', { name: 'Clear search' }))
    expect(screen.queryByRole('searchbox')).toBeNull()
    expect(screen.getByRole('button', { name: 'Remove filter Needs you' })).toBeTruthy()
  })
})
