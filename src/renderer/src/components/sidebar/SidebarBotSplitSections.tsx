import React from 'react'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import { sidebarSectionOrder, type SidebarSection } from '../../../../shared/sidebar-section-order'
import { sidebarSectionVisibility } from './sidebar-section-visibility'
import { SidebarBotGroupsSplit, SidebarBotsSplit } from './SidebarBotsSplit'
import { MainSidebarBotGroupsSection, MainSidebarBotsSection } from './sidebar-lazy-sections'
import { LoadingMarker, SidebarLoadingBoundary } from './SidebarLoadingStatus'

export function useMainSidebarSectionLayout(
  settings: Parameters<typeof sidebarSectionVisibility>[0],
  setScoped: boolean,
  sidebarBody: string
): {
  sectionOrder: readonly SidebarSection[]
  sectionsVisible: ReturnType<typeof sidebarSectionVisibility>
  botsShown: boolean
  botGroupsShown: boolean
  threadsEnabled: boolean
  threadsShown: boolean
  projectsHidden: boolean
  hasOtherSections: boolean
  projectsCollapsed: boolean
  botsOnly: boolean
  botGroupsOnly: boolean
} {
  const sidebarProjectsFirst = useAppStoreKey('sidebarProjectsFirst')
  const sidebarThreadsPosition = useAppStoreKey('sidebarThreadsPosition')
  const savedSectionOrder = useAppStoreKey('sidebarSectionOrder')
  const sectionOrder = sidebarSectionOrder({
    sidebarProjectsFirst,
    sidebarThreadsPosition,
    sidebarSectionOrder: savedSectionOrder
  })
  const botsEnabled = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsEnabled)
  const sectionsVisible = sidebarSectionVisibility(settings, botsEnabled)
  const mainList = !setScoped && sidebarBody !== 'agents'
  const botsShown = mainList && sectionsVisible.bots
  const botGroupsShown = mainList && sectionsVisible.botGroups
  const threadsEnabled = !setScoped && sectionsVisible.threads
  const threadsShown = mainList && sectionsVisible.threads
  const projectsHidden = mainList && !sectionsVisible.projects
  const hasOtherSections = botsShown || botGroupsShown
  const projectsCollapsed = useAppStoreKey(
    'collapsedGroups',
    (groups) => projectsHidden || (hasOtherSections && groups.has(PROJECTS_SECTION_GROUP_KEY))
  )
  return {
    sectionOrder,
    sectionsVisible,
    botsShown,
    botGroupsShown,
    threadsEnabled,
    threadsShown,
    projectsHidden,
    hasOtherSections,
    projectsCollapsed,
    botsOnly: projectsHidden && !botGroupsShown && !threadsShown,
    botGroupsOnly: projectsHidden && !botsShown && !threadsShown
  }
}

type MainSplitSectionProps = {
  shown: boolean
  sidebarOpen: boolean
  projectsCollapsed: boolean
  projectsHidden: boolean
  standalone: boolean
  projectsFirst: boolean
  onOpenBot: () => void
}

export function MainBotsSplitSection({
  shown,
  sidebarOpen,
  projectsCollapsed,
  projectsHidden,
  standalone,
  projectsFirst,
  onOpenBot
}: MainSplitSectionProps): React.JSX.Element | null {
  if (!shown || (!sidebarOpen && !MainSidebarBotsSection.isLoaded())) {
    return null
  }
  return (
    <SidebarBotsSplit
      projectsCollapsed={projectsCollapsed}
      projectsHidden={projectsHidden}
      standalone={standalone}
      projectsFirst={projectsFirst}
    >
      <SidebarLoadingBoundary section="bots">
        <MainSidebarBotsSection.WithFallback
          recoveryEnabled={sidebarOpen}
          sidebarOpen={sidebarOpen}
          fallback={<LoadingMarker active={sidebarOpen} />}
          onOpenBot={onOpenBot}
          reorderable={!standalone}
          standalone={standalone}
        />
      </SidebarLoadingBoundary>
    </SidebarBotsSplit>
  )
}

export function MainBotGroupsSplitSection({
  shown,
  sidebarOpen,
  projectsCollapsed,
  projectsHidden,
  standalone,
  projectsFirst,
  onOpenBot
}: MainSplitSectionProps): React.JSX.Element | null {
  if (!shown || (!sidebarOpen && !MainSidebarBotGroupsSection.isLoaded())) {
    return null
  }
  return (
    <SidebarBotGroupsSplit
      projectsCollapsed={projectsCollapsed}
      projectsHidden={projectsHidden}
      standalone={standalone}
      projectsFirst={projectsFirst}
    >
      <SidebarLoadingBoundary section="bots">
        <MainSidebarBotGroupsSection.WithFallback
          recoveryEnabled={sidebarOpen}
          sidebarOpen={sidebarOpen}
          fallback={<LoadingMarker active={sidebarOpen} />}
          onOpenBot={onOpenBot}
          reorderable={!standalone}
          standalone={standalone}
        />
      </SidebarLoadingBoundary>
    </SidebarBotGroupsSplit>
  )
}

export function isSectionBelowProjects(
  sectionOrder: readonly SidebarSection[],
  projectsHidden: boolean,
  section: SidebarSection
): boolean {
  return !projectsHidden && sectionOrder.indexOf('projects') < sectionOrder.indexOf(section)
}
