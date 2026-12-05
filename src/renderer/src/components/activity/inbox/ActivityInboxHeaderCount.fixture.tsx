import { useState } from 'react'
import { createPortal } from 'react-dom'
import { defineFixture } from '@/component-fixtures/component-fixture'
import SidebarHeader from '@/components/sidebar/chrome/SidebarHeader'
import type { ActivityInboxEntry } from './activity-inbox-entries'
import { ActivityInboxHeaderCount } from './ActivityInboxHeaderCount'
import { ActivityInboxMarkAllRead } from './ActivityInboxMarkAllRead'
import { ActivityInboxToolbar } from './ActivityInboxToolbar'

// Counting reads only `gone`, so placeholder rows stand in for real ones.
function fakeEntries(count: number, gone: boolean): Pick<ActivityInboxEntry, 'gone'>[] {
  return Array.from({ length: count + (gone ? 1 : 0) }, (_, index) =>
    index === count ? { gone: true } : {}
  )
}

// The sidebar's narrowest width, and a common one.
const SIDEBAR_WIDTHS = [220, 300]

type PreviewState = {
  count: number
  unreadsOnly?: boolean
  pending?: boolean
  gone?: boolean
}

function ActivityHeader({
  width,
  count,
  unreadsOnly = false,
  pending = false,
  gone = false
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
      {pending ? null : (
        <ActivityInboxHeaderCount rows={fakeEntries(count, gone)} target={countTarget} />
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
