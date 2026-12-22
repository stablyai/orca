import React from 'react'
import { RecoverableRenderErrorBoundary } from '@/components/error-boundaries/RecoverableRenderErrorBoundary'
import { LoadingMarker, SidebarLoadingBoundary, SidebarLoadingStatus } from './SidebarLoadingStatus'
import { lazyWithPreload } from '@/app-shell/startup/lazy-with-retry'
import { useAppStoreFields } from '@/store/use-app-store-keys'
import { selectRailPageHidesWorkspaceList } from '@/components/app-rail/app-rail-layout'
import type { SidebarAgentsListProps } from '../activity/sidebar/SidebarAgentsList'

// Load the shared Activity badge/list pipeline after the sidebar shell.
const SidebarAgentsList = lazyWithPreload(() => import('../activity/sidebar/SidebarAgentsList'))
const ActivityInbox = lazyWithPreload(() => import('../activity/inbox/ActivityInbox'))

export const preloadActivityInbox = ActivityInbox.preload

export function useActivityFolds() {
  // Retain collapse state and scroll geometry across Agents-list unmounts.
  const [agentsCollapsedGroupKeys, setAgentsCollapsedGroupKeys] = React.useState<
    ReadonlySet<string>
  >(() => new Set())
  return React.useMemo(
    () => ({
      collapsedGroupKeys: agentsCollapsedGroupKeys,
      onToggleGroupCollapse: (groupKey: string) =>
        setAgentsCollapsedGroupKeys((prev) => {
          const next = new Set(prev)
          if (next.has(groupKey)) {
            next.delete(groupKey)
          } else {
            next.add(groupKey)
          }
          return next
        })
    }),
    [agentsCollapsedGroupKeys]
  )
}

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
  if (!inbox) {
    return !hiddenByRailPage || SidebarAgentsList.isLoaded() ? (
      <RecoverableRenderErrorBoundary
        boundaryId="sidebar.activity"
        surface="sidebar"
        resetKey={visible}
        reportAsCrash={visible}
        fallback={visible ? undefined : () => null}
      >
        <SidebarLoadingBoundary section="activity">
          <SidebarAgentsList.WithFallback
            {...props}
            visible={visible}
            recoveryEnabled={visible}
            fallback={visible ? <LoadingMarker /> : null}
          />
        </SidebarLoadingBoundary>
      </RecoverableRenderErrorBoundary>
    ) : null
  }
  return visible ? (
    <ActivityInbox.WithFallback
      fallback={<SidebarLoadingStatus section="activity" />}
      actionsTarget={props.optionsTarget}
      countTarget={countTarget}
      readFilter={props.readFilter}
      setReadFilter={props.setReadFilter}
    />
  ) : null
}

const SidebarThreads = lazyWithPreload(() => import('./threads/SidebarThreads'))

export function ThreadsSection(props: {
  onOpen: () => void
  visible: boolean
  standalone: boolean
  projectsCollapsed: boolean
  projectsFirst: boolean
  botsShown?: boolean
  botGroupsShown?: boolean
}) {
  const { visible } = props
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="sidebar.threads"
      surface="sidebar"
      resetKey={visible}
      reportAsCrash={visible}
      fallback={visible ? undefined : () => null}
    >
      <SidebarThreads.WithFallback {...props} recoveryEnabled={visible} fallback={null} />
    </RecoverableRenderErrorBoundary>
  )
}
