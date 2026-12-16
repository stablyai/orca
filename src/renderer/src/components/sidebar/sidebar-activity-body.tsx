import React from 'react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { SidebarLoadingStatus } from './SidebarLoadingStatus'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectRailPageHidesWorkspaceList } from '@/components/app-rail/app-rail-layout'
import type { SidebarAgentsListProps } from '../activity/sidebar/SidebarAgentsList'

// Load the shared Activity badge/list pipeline after the sidebar shell.
const SidebarAgentsList = lazyWithPreload(() => import('../activity/sidebar/SidebarAgentsList'))
const ActivityInbox = lazyWithPreload(() => import('../activity/inbox/ActivityInbox'))

// The legacy list also supplies the bell badge. The inbox only mounts while open.
export function SidebarActivityBody({
  inbox,
  countTarget,
  ...props
}: SidebarAgentsListProps & {
  inbox: boolean
  /** The header's slot after its Activity title, for the inbox's row count. */
  countTarget?: HTMLElement | null
}): React.JSX.Element | null {
  const hiddenByRailPage = useAppStoreFields(
    ['activeView', 'settings'],
    selectRailPageHidesWorkspaceList
  )
  const visible = props.active && !hiddenByRailPage
  const fallback = visible ? <SidebarLoadingStatus section="activity" /> : null
  if (!inbox) {
    return !hiddenByRailPage || SidebarAgentsList.isLoaded() ? (
      <RecoverableRenderErrorBoundary
        boundaryId="sidebar.activity"
        surface="sidebar"
        resetKey={visible}
        reportAsCrash={visible}
        fallback={visible ? undefined : () => null}
      >
        <SidebarAgentsList.WithFallback
          {...props}
          visible={visible}
          recoveryEnabled={visible}
          fallback={fallback}
        />
      </RecoverableRenderErrorBoundary>
    ) : null
  }
  return visible ? (
    <ActivityInbox.WithFallback
      fallback={fallback}
      actionsTarget={props.optionsTarget}
      countTarget={countTarget}
      readFilter={props.readFilter}
      setReadFilter={props.setReadFilter}
    />
  ) : null
}
