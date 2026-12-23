import { useEffect, useLayoutEffect, useState, type ReactNode } from 'react'
import { flushSync } from 'react-dom'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import type { SidebarSection } from '../../../../shared/sidebar-section-order'
import { SidebarBotsSplit } from './SidebarBotsSplit'
import { LoadingMarker, SidebarLoadingBoundary } from './SidebarLoadingStatus'
import { MainSidebarBotsSection } from './sidebar-lazy-sections'
import { readSidebarRevealTarget } from './sidebar-reveal-target-state'
import { isPendingBotsReveal } from './worktree-list/navigation/bots-pending-reveal'
import { FOCUS_SIDEBAR_PROJECTS_EVENT } from './worktree-list/navigation/focus-workspace-surface'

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
  if (tabbed && (rowsMounted || threads)) {
    return (
      <SidebarSectionTabs
        projects={rowsMounted && projects}
        bots={rowsMounted && bots}
        threads={threads}
        visible={rowsMounted}
      />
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

type SectionTab = SidebarSection
const TAB_STORAGE_KEY = 'orca.sidebar.sectionTab.v1'

function readSavedTab(): SectionTab {
  try {
    const saved = localStorage.getItem(TAB_STORAGE_KEY)
    return saved === 'bots' || saved === 'threads' ? saved : 'projects'
  } catch {
    return 'projects'
  }
}

function saveTab(tab: SectionTab): void {
  try {
    localStorage.setItem(TAB_STORAGE_KEY, tab)
  } catch {
    // The selected tab still works when storage is unavailable.
  }
}

function readPendingTab(): SectionTab | undefined {
  const { pendingRevealWorktree, pendingRevealSidebarRow } = useAppStore.getState()
  if (pendingRevealSidebarRow) {
    return 'projects'
  }
  if (pendingRevealWorktree) {
    return isPendingBotsReveal(pendingRevealWorktree) ? 'bots' : 'projects'
  }
  return undefined
}

function SidebarSectionTabs({
  projects,
  bots,
  threads,
  visible
}: Record<SectionTab, ReactNode> & { visible: boolean }): React.JSX.Element {
  const t = useTranslate()
  const [selectedTab, setTab] = useState(() => readPendingTab() ?? readSavedTab())
  const tab = selectedTab === 'threads' && !threads ? 'projects' : selectedTab
  if (tab !== selectedTab) {
    setTab(tab)
  }
  const sections: SectionTab[] = threads ? ['projects', 'bots', 'threads'] : ['projects', 'bots']
  const labels = {
    projects: t('dashboard.sidebar.projects', 'Projects'),
    bots: t('bots.section.title', 'Bots'),
    threads: t('threads.title', 'Threads')
  }
  const panels = { projects, bots, threads }

  useEffect(() => saveTab(tab), [tab])

  useLayoutEffect(() => {
    const showRevealSection = (event: Event): void => {
      const section =
        event instanceof CustomEvent && event.detail?.target?.type === 'sidebar-row'
          ? 'projects'
          : readSidebarRevealTarget().section
      if (section === 'projects' || section === 'bots') {
        setTab(section)
      }
    }
    const showProjects = (): void => flushSync(() => setTab('projects'))
    const unsubscribe = subscribeAppStoreKeys(
      ['pendingRevealWorktree', 'pendingRevealSidebarRow'],
      () => {
        const section = readPendingTab()
        if (section) {
          setTab(section)
        }
      }
    )
    window.addEventListener(FOCUS_SIDEBAR_PROJECTS_EVENT, showProjects)
    window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, showRevealSection)
    return () => {
      unsubscribe()
      window.removeEventListener(FOCUS_SIDEBAR_PROJECTS_EVENT, showProjects)
      window.removeEventListener(
        SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
        showRevealSection
      )
    }
  }, [])

  return (
    <Tabs
      data-sidebar-tabs-list=""
      className={cn('isolate min-h-30 flex-1', !visible && 'hidden')}
      value={tab}
      onValueChange={(value) => {
        if (value === 'projects' || value === 'bots' || (value === 'threads' && threads)) {
          setTab(value)
        }
      }}
    >
      <TabsList
        size="segmented"
        aria-label={t('settings.sidebarLayout.label', 'Sidebar layout')}
        className="mx-2 mt-2 w-auto shrink-0"
      >
        {sections.map((section) => (
          <TabsTrigger key={section} value={section}>
            {labels[section]}
          </TabsTrigger>
        ))}
      </TabsList>
      <div className="relative min-h-0 flex-1">
        {sections.map((section) => (
          <div
            key={section}
            inert={tab !== section}
            className="absolute inset-0 flex flex-col inert:opacity-0"
          >
            <TabsContent value={section} forceMount className="flex min-h-0 flex-col">
              <div className="worktree-sidebar-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto">
                {panels[section]}
              </div>
            </TabsContent>
          </div>
        ))}
      </div>
    </Tabs>
  )
}
