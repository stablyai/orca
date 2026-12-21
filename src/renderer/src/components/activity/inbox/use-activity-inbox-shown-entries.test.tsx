// @vitest-environment happy-dom
import { cleanup, render } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../../shared/bots/bot-item.test-fixture'
import type { BotItem } from '../../../../../shared/bots/bot-items'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import type { ActivityInboxStatusFilter } from './activity-inbox-filters'

const host = vi.hoisted(
  (): {
    live: boolean
    read: { items: BotItem[]; counts: object; seenEventId: string } | null
    landed: boolean
    pending: boolean
    refreshFailed: boolean
  } => ({
    live: true,
    read: null,
    landed: true,
    pending: false,
    refreshFailed: false
  })
)

vi.mock('./use-bot-needs-you-items', () => ({
  useBotNeedsYouItems: () => ({
    read: host.read,
    state: 'ready',
    retry: () => {},
    landed: host.landed,
    pending: host.pending,
    refreshFailed: host.refreshFailed
  })
}))

vi.mock('@/lib/bot-catalog-snapshot', () => ({
  readBotHostState: () => (host.live ? 'live' : 'offline'),
  subscribeToBotChanges: () => () => {}
}))

const { useActivityInboxShownEntries } = await import('./use-activity-inbox-shown-entries')

const bot = { id: 'bot-1', hostId: 'local', name: 'Seeded bot' }
const waiting = makeTestBotItem(7, {
  uid: 'item-7',
  status: 'needs_you',
  snoozedUntil: null,
  lastActivityAt: 1_000,
  othersLastEventId: 'e1',
  lastEventId: 'e1'
})
const read = (items: BotItem[]) => ({ items, counts: {}, seenEventId: 'e1' })

function itemEntry(key: string, gone = false): ActivityInboxEntry {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook and filters read only these fields.
  return {
    kind: 'item',
    key,
    at: 1_000,
    read: false,
    ...(gone ? { gone: true } : {}),
    bot,
    item: waiting
  } as unknown as ActivityInboxEntry
}

const goneItem = itemEntry('item:gone', true)
const otherItem = itemEntry('item:other')
const entries = [goneItem, otherItem]

let shown: string[] = []
function Probe({
  popoverItemKey = null,
  statusFilter = 'attention'
}: {
  popoverItemKey?: string | null
  statusFilter?: ActivityInboxStatusFilter
}): null {
  shown = useActivityInboxShownEntries({
    orderedEntries: entries,
    openedKey: goneItem.key,
    popoverItemKey,
    unreadsOnly: false,
    keptWhileUnreadsOnly: new Set(),
    statusFilter,
    searchQuery: ''
  }).map((entry) => entry.key)
  return null
}

beforeEach(() => {
  vi.stubGlobal('IS_REACT_ACT_ENVIRONMENT', true)
  host.live = true
  host.read = read([waiting])
  host.landed = true
  host.pending = false
  host.refreshFailed = false
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

it('keeps the kept item under Needs attention until a live read shows it left Needs you', () => {
  const view = render(<Probe />)
  // Still in Needs you: the fresh read lists it, so the row stays.
  expect(shown).toEqual([goneItem.key, otherItem.key])

  // The item moved on and the fresh read dropped it: the attention filter hides the kept row.
  host.read = read([])
  view.rerender(<Probe />)
  expect(shown).toEqual([otherItem.key])

  // No status filter still keeps the opened row, reading "No longer needs you".
  view.rerender(<Probe statusFilter="all" />)
  expect(shown).toEqual([goneItem.key, otherItem.key])
})

it('keeps the row while its popover is open, and while the row cannot confirm it left', () => {
  host.read = read([])
  const view = render(<Probe popoverItemKey={goneItem.key} />)
  expect(shown).toEqual([goneItem.key, otherItem.key])

  view.rerender(<Probe />)
  expect(shown).toEqual([otherItem.key])

  // Offline host, a pending or failed re-read, or a kept (not landed) list: keeps the row.
  for (const unconfirmed of [
    () => {
      host.live = false
    },
    () => {
      host.live = true
      host.pending = true
    },
    () => {
      host.pending = false
      host.refreshFailed = true
    },
    () => {
      host.refreshFailed = false
      host.landed = false
    }
  ]) {
    unconfirmed()
    view.rerender(<Probe popoverItemKey={null} />)
    expect(shown).toEqual([goneItem.key, otherItem.key])
  }
})
