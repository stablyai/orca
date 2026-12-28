import { useState } from 'react'
import { createPortal } from 'react-dom'
import { defineFixture } from '@/component-fixtures/component-fixture'
import SidebarHeader from '@/components/sidebar/chrome/SidebarHeader'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { ActivityInboxHeaderCount } from './ActivityInboxHeaderCount'
import { ActivityInboxMarkAllRead } from './ActivityInboxMarkAllRead'
import { ActivityInboxToolbar } from './ActivityInboxToolbar'
import { withOpenedEntry } from './activity-inbox-opened'
import { INBOX_ENTRIES, THREADS } from '../sidebar/activity-inbox-v1-data-fixture'
import { botRefKey } from '@/lib/bot-hosts'
import { buildBotItemEntries, itemEntryKey } from './activity-inbox-bot-item-reads'
import { botItemMarkKey } from './activity-inbox-bot-item-marks'
import { botItemEventId } from '../../../../../shared/bots/items/bot-items'

type BotItemState = 'cleared' | 'newer' | 'oldHost'

// Counting only reads retention flags, so placeholder rows stand in for real ones.
function fakeEntries(
  count: number,
  gone: boolean,
  openedOnly: boolean,
  botItemState?: BotItemState
): Pick<ActivityInboxEntry, 'gone' | 'openedOnly'>[] {
  const rows: Pick<ActivityInboxEntry, 'gone' | 'openedOnly'>[] = Array.from(
    { length: count },
    () => ({})
  )
  if (gone) {
    rows.push({ gone: true })
  }
  if (openedOnly) {
    const waiting = THREADS[1]
    rows.push(
      ...withOpenedEntry(
        [],
        {
          kind: 'agent',
          key: `agent:${waiting.paneKey}`,
          at: waiting.latestTimestamp,
          thread: waiting,
          ask: true,
          read: !waiting.unread,
          bot: null
        },
        [{ ...waiting, currentAgentState: 'working', currentAgentEntry: null }]
      )
    )
  }
  if (botItemState) {
    const source = INBOX_ENTRIES.find((entry) => entry.kind === 'item')
    if (!source) {
      throw new Error('Missing bot item fixture')
    }
    const { bot } = source
    const cleared = 4
    const item = {
      ...source.item,
      othersLastEventId: botItemEventId(cleared + (botItemState === 'newer' ? 1 : 0))
    }
    const key = botRefKey(bot)
    rows.push(
      ...buildBotItemEntries(
        new Map([
          [
            key,
            {
              items: [item],
              open: [item],
              seen: botItemState === 'oldHost' ? null : 0,
              landed: true,
              current: true,
              failed: false,
              source: null
            }
          ]
        ]),
        new Map([[key, bot]]),
        { [botItemMarkKey(bot, item)]: { cleared } },
        itemEntryKey(bot, item)
      )
    )
  }
  return rows
}

// The sidebar's narrowest width, and a common one.
const SIDEBAR_WIDTHS = [220, 300]

type PreviewState = {
  count: number
  unreadsOnly?: boolean
  pending?: boolean
  gone?: boolean
  openedOnly?: boolean
  showCount?: boolean
  botItemState?: BotItemState
}

function ActivityHeader({
  width,
  count,
  unreadsOnly = false,
  pending = false,
  gone = false,
  openedOnly = false,
  showCount = true,
  botItemState
}: PreviewState & { width: number }) {
  const [countTarget, setCountTarget] = useState<HTMLSpanElement | null>(null)
  const [actionsTarget, setActionsTarget] = useState<HTMLDivElement | null>(null)
  return (
    <div className="shrink-0 bg-worktree-sidebar pb-1" style={{ width }}>
      <SidebarHeader
        activityInbox
        onWorkspaceBoardMenuOpenChange={() => {}}
        activityOptionsTarget={setActionsTarget}
        activityCountTarget={setCountTarget}
      />
      {!showCount ? null : (
        <ActivityInboxHeaderCount
          rows={fakeEntries(count, gone, openedOnly, botItemState)}
          target={countTarget}
          pending={pending}
        />
      )}
      {actionsTarget
        ? createPortal(
            <ActivityInboxMarkAllRead disabled={false} onMarkAllRead={() => {}} />,
            actionsTarget
          )
        : null}
      <ActivityInboxToolbar
        pickedCount={0}
        pickableCount={count}
        readCount={0}
        pickedHasRead={false}
        pickedHasUnread={false}
        pickedHasClearable={false}
        unreadsOnly={unreadsOnly}
        onUnreadsOnlyChange={() => {}}
        onStatusFilterChange={() => {}}
        onSearchQueryChange={() => {}}
        onPickAll={() => {}}
        onPickPreset={() => {}}
        onBulk={() => {}}
      />
    </div>
  )
}

function fixtureAt(state: PreviewState) {
  return defineFixture({
    width: 592,
    store: { sidebarBody: 'agents' },
    render: () => (
      <div className="flex items-start gap-4 p-2">
        {SIDEBAR_WIDTHS.map((width) => (
          <ActivityHeader key={width} width={width} {...state} />
        ))}
      </div>
    )
  })
}

export const zero = fixtureAt({ count: 0 })
export const one = fixtureAt({ count: 1 })
export const twelve = fixtureAt({ count: 12 })
export const ninetyNine = fixtureAt({ count: 99 })
export const overNinetyNine = fixtureAt({ count: 100 })
export const thousands = fixtureAt({ count: 1234 })

function InteractiveCountHeader() {
  const [count, setCount] = useState(100)
  return (
    <div className="flex flex-col gap-2 p-2">
      <div className="flex items-start gap-4" data-testid="count-headers">
        {SIDEBAR_WIDTHS.map((width) => (
          <ActivityHeader key={width} width={width} count={count} />
        ))}
      </div>
      <div className="flex flex-wrap items-center gap-1.5 text-xs">
        {[
          { id: 'to-99', label: '→ 99', value: 99 },
          { id: 'to-100', label: '→ 100', value: 100 },
          { id: 'to-1234', label: '→ 1234', value: 1234 },
          { id: 'to-1184', label: '− 50 (1184)', value: 1184 },
          { id: 'to-9', label: '→ 9', value: 9 },
          { id: 'to-10', label: '→ 10', value: 10 },
          { id: 'to-1', label: '→ 1', value: 1 },
          { id: 'to-0', label: '→ 0', value: 0 }
        ].map(({ id, label, value }) => (
          <button
            key={id}
            type="button"
            data-testid={id}
            className="rounded border border-border px-2 py-0.5 text-muted-foreground hover:bg-muted"
            onClick={() => setCount(value)}
          >
            {label}
          </button>
        ))}
      </div>
    </div>
  )
}

export const countChange = defineFixture({
  width: 592,
  store: { sidebarBody: 'agents' },
  render: () => <InteractiveCountHeader />
})
export const zeroUnreads = fixtureAt({ count: 0, unreadsOnly: true })
export const unreadsOn = fixtureAt({ count: 12, unreadsOnly: true })
export const overNinetyNineUnreads = fixtureAt({ count: 240, unreadsOnly: true })
export const loading = fixtureAt({ count: 12, pending: true })
export const gone = fixtureAt({ count: 12, gone: true })
export const onlyGone = fixtureAt({ count: 0, gone: true })
export const openedOnly = fixtureAt({ count: 12, openedOnly: true })
export const onlyOpened = fixtureAt({ count: 0, openedOnly: true })
export const before = fixtureAt({ count: 12, showCount: false })
export const clearedOpenItem = fixtureAt({ count: 12, botItemState: 'cleared' })
export const onlyClearedItem = fixtureAt({ count: 0, botItemState: 'cleared' })
export const newItemEvent = fixtureAt({ count: 0, botItemState: 'newer' })
export const olderHostItem = fixtureAt({ count: 0, botItemState: 'oldHost' })
