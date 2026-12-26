import React from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  currentWindowBotClaims,
  currentWindowWorkspaceClaims,
  isBotWindow,
  useWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../../shared/sidebar-list/sections/group-keys'
import { SidebarBotsSection } from '../sidebar-lazy-sections'
import { SidebarLoadingBoundary, SidebarLoadingStatus } from '../SidebarLoadingStatus'
import { SidebarBotsSplit, SidebarProjectsListSlot } from '../SidebarBotsSplit'
import SidebarHeader from './SidebarHeader'
import { WorktreeListGate } from '../worktree-list/listing/WorktreeListGate'
import { ScopedWindowSidebarList } from './ScopedWindowSidebarList'

type SecondarySidebarContentProps = {
  onOpenBot: () => void
} & Omit<React.ComponentProps<typeof ScopedWindowSidebarList>, 'projectRepoId' | 'focusOnMount'>

/** Renders a popped-out sidebar window's Bots section, Projects section, or both when mixed. */
export function SecondarySidebarContent({
  onOpenBot,
  visible,
  worktreeScrollOffsetRef,
  worktreeScrollAnchorRef,
  onWorkspaceBoardMenuOpenChange,
  onProjectsCollapseTargetChange,
  ...listProps
}: SecondarySidebarContentProps): React.JSX.Element {
  const snapshot = useWindowOwnershipSnapshot()
  const botClaims = currentWindowBotClaims(snapshot)
  const workspaceClaims = currentWindowWorkspaceClaims(snapshot)
  const sidebarProjectsFirst = useAppStoreKey('sidebarProjectsFirst')
  const projectsCollapsed = useAppStoreKey('collapsedGroups', (collapsedGroups) =>
    collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY)
  )

  const hasBots = botClaims.length > 0
  const hasWorkspaces = workspaceClaims.length > 0

  if ((hasBots && !hasWorkspaces) || (!hasBots && !hasWorkspaces && isBotWindow())) {
    return (
      <SidebarBotsSection.WithFallback
        fallback={<SidebarLoadingStatus section="bots" />}
        onOpenBot={onOpenBot}
        windowScoped
      />
    )
  }

  if (!hasBots) {
    return (
      <ScopedWindowSidebarList
        {...listProps}
        visible={visible}
        worktreeScrollOffsetRef={worktreeScrollOffsetRef}
        worktreeScrollAnchorRef={worktreeScrollAnchorRef}
        onWorkspaceBoardMenuOpenChange={onWorkspaceBoardMenuOpenChange}
        onProjectsCollapseTargetChange={onProjectsCollapseTargetChange}
      />
    )
  }

  const botsSection = (
    <SidebarBotsSplit
      key="bots"
      projectsCollapsed={projectsCollapsed}
      projectsFirst={sidebarProjectsFirst}
    >
      <SidebarLoadingBoundary section="bots">
        <SidebarBotsSection.WithFallback
          fallback={<SidebarLoadingStatus section="bots" />}
          onOpenBot={onOpenBot}
          windowScoped
          mixedSidebar
          flushTop={!sidebarProjectsFirst}
        />
      </SidebarLoadingBoundary>
    </SidebarBotsSplit>
  )

  const projectsSection = (
    <React.Fragment key="projects">
      <SidebarHeader
        flushTop={sidebarProjectsFirst}
        collapsible
        reorderable={false}
        windowScoped
        projectsCollapseTarget={onProjectsCollapseTargetChange}
        onWorkspaceBoardMenuOpenChange={onWorkspaceBoardMenuOpenChange}
      />
      <SidebarProjectsListSlot botsShown collapsed={projectsCollapsed}>
        <WorktreeListGate
          {...listProps}
          visible={visible && !projectsCollapsed}
          scrollOffsetRef={worktreeScrollOffsetRef}
          scrollAnchorRef={worktreeScrollAnchorRef}
        />
      </SidebarProjectsListSlot>
    </React.Fragment>
  )

  return sidebarProjectsFirst ? (
    <>
      {projectsSection}
      {botsSection}
    </>
  ) : (
    <>
      {botsSection}
      {projectsSection}
    </>
  )
}
