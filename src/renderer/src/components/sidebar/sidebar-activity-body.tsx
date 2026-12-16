import React from 'react'
import { SidebarLoadingStatus } from './SidebarLoadingStatus'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { useAppStore } from '@/store'
import { selectRailPageHidesWorkspaceList } from '@/components/app-rail/app-rail-layout'
import type { SidebarAgentsListProps } from '../activity/sidebar/SidebarAgentsList'

// Load the shared Activity badge/list pipeline after the sidebar shell.
const SidebarAgentsList = lazyWithPreload(() => import('../activity/sidebar/SidebarAgentsList'))
const ActivityInbox = lazyWithPreload(() => import('../activity/inbox/ActivityInbox'))

/**
 * The sidebar's Activity body. Rail off: today's list, and its bell badge while closed. Rail on: the inbox, mounted
 * only while it shows, so nothing runs for Activity while it is closed or a rail page hides the list (the rail's
 * own dot covers that). Going to a rail page counts as leaving Activity.
 */
export function SidebarActivityBody({
  inbox,
  countTarget,
  ...props
}: SidebarAgentsListProps & {
  inbox: boolean
  /** The header's slot after its Activity title, for the inbox's row count. */
  countTarget?: HTMLElement | null
}): React.JSX.Element | null {
  const hiddenByRailPage = useAppStore(selectRailPageHidesWorkspaceList)
  const fallback = props.active ? <SidebarLoadingStatus section="activity" /> : null
  if (!inbox) {
    return <SidebarAgentsList.WithFallback fallback={fallback} {...props} />
  }
  return props.active && !hiddenByRailPage ? (
    <ActivityInbox.WithFallback
      fallback={fallback}
      actionsTarget={props.optionsTarget}
      countTarget={countTarget}
      readFilter={props.readFilter}
      setReadFilter={props.setReadFilter}
    />
  ) : null
}
