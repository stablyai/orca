import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { selectBotsEnabled } from '@/lib/bots-enabled'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import { PROJECTS_SECTION_GROUP_KEY } from '#shared/sidebar-list/sections/group-keys'
import { sidebarSectionOrder } from '#shared/sidebar-section-order'
import { sidebarSectionVisibility } from './sidebar-section-visibility'

/** Which of Bots, Projects and Threads the sidebar shows, in what order, and which one stands alone. */
export function useSidebarSectionLayout({
  settings,
  popoutWindow,
  showingAgents
}: {
  settings: GlobalSettings | null
  /** Project, tab and secondary windows ignore the section choices. */
  popoutWindow: boolean
  showingAgents: boolean
}) {
  const projectsFirst = useAppStoreKey('sidebarProjectsFirst')
  const threadsPosition = useAppStoreKey('sidebarThreadsPosition')
  const botsEnabled = useAppStoreFields(['settings', 'orcaProfileAuthStatus'], selectBotsEnabled)
  const chosen = sidebarSectionVisibility(settings, botsEnabled)
  const sectionsShown = !popoutWindow && !showingAgents
  const botsShown = sectionsShown && chosen.bots
  const threadsShown = sectionsShown && chosen.threads
  const projectsHidden = sectionsShown && !chosen.projects
  const projectsCollapsed = useAppStoreKey(
    'collapsedGroups',
    (groups) => projectsHidden || (botsShown && groups.has(PROJECTS_SECTION_GROUP_KEY))
  )
  const order = sidebarSectionOrder({
    sidebarProjectsFirst: projectsFirst,
    sidebarThreadsPosition: threadsPosition
  })
  return {
    order,
    projectsFirst,
    bots: { shown: botsShown, standalone: projectsHidden && !threadsShown },
    projects: {
      turnedOff: !popoutWindow && !chosen.projects,
      hidden: projectsHidden,
      collapsed: projectsCollapsed
    },
    threads: {
      /** Turned on, so its history stays mounted even while Agents covers the sections. */
      enabled: !popoutWindow && chosen.threads,
      shown: threadsShown,
      standalone: projectsHidden && !botsShown,
      /** Whether the open list Threads shares its height with sits above it. */
      belowOpenSection:
        order.indexOf(projectsCollapsed ? 'bots' : 'projects') < order.indexOf('threads')
    }
  }
}
