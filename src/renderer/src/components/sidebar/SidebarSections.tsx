import type { ReactNode } from 'react'
import type { SidebarSection } from '../../../../shared/sidebar-section-order'
import { SidebarBotsSplit } from './SidebarBotsSplit'
import { LoadingMarker, SidebarLoadingBoundary } from './SidebarLoadingStatus'
import { SidebarSectionTabs } from './SidebarSectionTabs'
import { MainSidebarBotsSection } from './sidebar-lazy-sections'

export function SidebarSections({
  projects,
  threads,
  order,
  rowsMounted,
  sidebarOpen,
  botsShown,
  botsOnly,
  projectsHidden,
  projectsCollapsed,
  projectsFirst,
  tabbed,
  onOpenBot
}: {
  projects: ReactNode
  threads: ReactNode
  order: readonly SidebarSection[]
  rowsMounted: boolean
  sidebarOpen: boolean
  botsShown: boolean
  botsOnly: boolean
  projectsHidden: boolean
  projectsCollapsed: boolean
  projectsFirst: boolean
  tabbed: boolean
  onOpenBot: () => void
}): ReactNode {
  const bots = botsShown && (sidebarOpen || MainSidebarBotsSection.isLoaded() || tabbed) && (
    <SidebarLoadingBoundary section="bots">
      <MainSidebarBotsSection.WithFallback
        recoveryEnabled={sidebarOpen}
        sidebarOpen={sidebarOpen}
        fallback={<LoadingMarker active={sidebarOpen} />}
        onOpenBot={onOpenBot}
        reorderable={!botsOnly && !tabbed}
        standalone={botsOnly || tabbed}
      />
    </SidebarLoadingBoundary>
  )
  if (tabbed && rowsMounted) {
    return (
      <>
        <SidebarSectionTabs projects={projects} bots={bots} />
        {threads}
      </>
    )
  }
  const sections = {
    projects,
    threads,
    bots: bots && (
      <SidebarBotsSplit
        key="bots"
        projectsCollapsed={projectsCollapsed}
        projectsHidden={projectsHidden}
        standalone={botsOnly}
        projectsFirst={projectsFirst}
      >
        {bots}
      </SidebarBotsSplit>
    )
  }
  return order.map((section) => (rowsMounted || section === 'threads' ? sections[section] : null))
}
