import React from 'react'
import { appStoreActions } from '@/store/actions'
import { ActivityStatusGroupHeader } from '../thread-list/activity-thread-controls'
import type { ActivityInboxHeading } from './use-activity-inbox-groups'

export function ActivityInboxGroupHeadingRow({
  heading
}: {
  heading: ActivityInboxHeading
}): React.JSX.Element {
  const { group, collapsed } = heading
  return (
    <div role="listitem" className="pb-1">
      <ActivityStatusGroupHeader
        group={{ label: group.label, threads: group.items }}
        collapsed={collapsed}
        onToggle={() => appStoreActions.toggleAgentsCollapsedGroup(group.key)}
      />
    </div>
  )
}
