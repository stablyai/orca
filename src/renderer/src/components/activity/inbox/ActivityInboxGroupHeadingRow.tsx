import React from 'react'
import { ActivityStatusGroupHeader } from '../thread-list/activity-thread-controls'
import type { ActivityInboxHeading } from './use-activity-inbox-groups'

export const ActivityInboxGroupHeadingRow = React.memo(function ActivityInboxGroupHeadingRow({
  heading,
  onToggle
}: {
  heading: ActivityInboxHeading
  onToggle: (key: string) => void
}): React.JSX.Element {
  const { group, collapsed } = heading
  return (
    <div role="listitem" className="pb-1">
      <ActivityStatusGroupHeader
        group={{ label: group.label, threads: group.items }}
        collapsed={collapsed}
        onToggle={() => onToggle(group.key)}
      />
    </div>
  )
})
