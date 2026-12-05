import { useState } from 'react'
import { createPortal } from 'react-dom'
import { defineFixture } from '@/component-fixtures/component-fixture'
import SidebarHeader from '@/components/sidebar/chrome/SidebarHeader'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { ActivityInboxHeaderCount } from './ActivityInboxHeaderCount'
import { ActivityInboxMarkAllRead } from './ActivityInboxMarkAllRead'
import { ActivityInboxToolbar } from './ActivityInboxToolbar'
import { withOpenedEntry } from './activity-inbox-opened'
import { THREADS } from '../sidebar/activity-inbox-v1-data-fixture'

// Counting only reads retention flags, so placeholder rows stand in for real ones.
function fakeEntries(
  count: number,
  gone: boolean,
  openedOnly: boolean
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
}

function ActivityHeader({
  width,
  count,
  unreadsOnly = false,
  pending = false,
  gone = false,
  openedOnly = false,
  showCount = true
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
          rows={fakeEntries(count, gone, openedOnly)}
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
export const zeroUnreads = fixtureAt({ count: 0, unreadsOnly: true })
export const unreadsOn = fixtureAt({ count: 12, unreadsOnly: true })
export const overNinetyNineUnreads = fixtureAt({ count: 240, unreadsOnly: true })
export const loading = fixtureAt({ count: 12, pending: true })
export const gone = fixtureAt({ count: 12, gone: true })
export const onlyGone = fixtureAt({ count: 0, gone: true })
export const openedOnly = fixtureAt({ count: 12, openedOnly: true })
export const onlyOpened = fixtureAt({ count: 0, openedOnly: true })
export const before = fixtureAt({ count: 12, showCount: false })
