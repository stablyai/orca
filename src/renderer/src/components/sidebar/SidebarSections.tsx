import {
  createContext,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useState,
  type Dispatch,
  type ReactNode,
  type SetStateAction
} from 'react'
import { flushSync } from 'react-dom'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import {
  clearBotsRevealPending,
  readRetainedBotsTarget,
  RetainedBotsReveal,
  type BotsRevealIntent
} from '@/components/bots/bots-sidebar-reveal-request'
import type { SidebarSection } from '../../../../shared/sidebar-section-order'
import { SidebarBotsSplit } from './SidebarBotsSplit'
import { LoadingMarker, SidebarLoadingBoundary } from './SidebarLoadingStatus'
import { MainSidebarBotsSection } from './sidebar-lazy-sections'
import { readSidebarRevealTarget } from './sidebar-reveal-target-state'
import type { SavedThread } from './threads/thread-record'
import { isPendingBotsReveal } from './worktree-list/navigation/bots-pending-reveal'
import { isPendingRevealOwnedOutsideProjects } from './worktree-list/navigation/pending-reveal-inputs'
import { FOCUS_SIDEBAR_PROJECTS_EVENT } from './worktree-list/navigation/focus-workspace-surface'
import { subscribeSidebarKeyboardPreview } from './worktree-list/navigation/sidebar-keyboard-cycle-state'

type ThreadHistory = {
  profile: string | null
  rows: Map<string, SavedThread>
  live?: Map<string, SavedThread>
}

export const SidebarThreadHistory = createContext<
  [ThreadHistory, Dispatch<SetStateAction<ThreadHistory>>] | null
>(null)

function ThreadHistoryProvider({ children }: { children: ReactNode }) {
  const history = useState<ThreadHistory>(() => ({ profile: null, rows: new Map() }))
  return <SidebarThreadHistory.Provider value={history}>{children}</SidebarThreadHistory.Provider>
}

export function SidebarSections({
  projects,
  threads,
  order,
  rowsMounted,
  sidebarOpen,
  botsShown,
  projectsHidden,
  projectsCollapsed,
  tabs,
  onOpenBot
}: {
  projects: ReactNode
  threads: ReactNode
  order: readonly SidebarSection[]
  rowsMounted: boolean
  sidebarOpen: boolean
  botsShown: boolean
  projectsHidden: boolean
  projectsCollapsed: boolean
  tabs: readonly SidebarSection[]
  onOpenBot: () => void
}): ReactNode {
  const tabbed = tabs.length > 1
  const botsOnly = projectsHidden && !threads
  const retainBots = botsShown && rowsMounted
  const retainedReveal = useMemo<{ current: BotsRevealIntent | null } | null>(
    () => (retainBots ? { current: null } : null),
    [retainBots]
  )
  useEffect(
    () => () => {
      const intent = retainedReveal?.current
      if (intent) {
        retainedReveal.current = null
        clearBotsRevealPending(intent)
      }
    },
    [retainedReveal]
  )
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
  const sections = {
    projects,
    threads,
    bots: bots && (
      <SidebarBotsSplit
        key="bots"
        projectsCollapsed={projectsCollapsed}
        projectsHidden={projectsHidden}
        standalone={botsOnly}
        projectsFirst={order.indexOf('projects') < order.indexOf('bots')}
      >
        {bots}
      </SidebarBotsSplit>
    )
  }
  return (
    <ThreadHistoryProvider>
      <RetainedBotsReveal.Provider value={retainedReveal}>
        {tabbed ? (
          <SidebarSectionTabs
            panels={{ projects: rowsMounted && projects, bots: rowsMounted && bots, threads }}
            sections={tabs}
            visible={rowsMounted}
          />
        ) : (
          order.map((section) => (rowsMounted || section === 'threads' ? sections[section] : null))
        )}
      </RetainedBotsReveal.Provider>
    </ThreadHistoryProvider>
  )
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
  const { pendingRevealWorktree, pendingRevealSidebarRow, agentSendPopoverTargetMode } =
    useAppStore.getState()
  if (pendingRevealSidebarRow) {
    return 'projects'
  }
  if (!pendingRevealWorktree) {
    return undefined
  }
  if (isPendingBotsReveal(pendingRevealWorktree)) {
    return 'bots'
  }
  if (
    agentSendPopoverTargetMode?.worktreeId === pendingRevealWorktree.worktreeId ||
    !isPendingRevealOwnedOutsideProjects(pendingRevealWorktree)
  ) {
    return 'projects'
  }
  return undefined
}

function SidebarSectionTabs({
  panels,
  sections,
  visible
}: {
  panels: Record<SectionTab, ReactNode>
  sections: readonly SectionTab[]
  visible: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const retained = useContext(RetainedBotsReveal)
  const [selectedTab, setTab] = useState(() => {
    const pending = readPendingTab()
    return pending && sections.includes(pending) ? pending : readSavedTab()
  })
  const tab = sections.includes(selectedTab) ? selectedTab : sections[0]
  const projectsAvailable = sections.includes('projects')
  const botsAvailable = sections.includes('bots')
  const labels = {
    projects: t('dashboard.sidebar.projects', 'Projects'),
    bots: t('bots.section.title', 'Bots'),
    threads: t('threads.title', 'Threads')
  }
  useEffect(() => saveTab(selectedTab), [selectedTab])

  useLayoutEffect(() => {
    const selectRevealTab = (section: SectionTab | 'none' | undefined): void => {
      if ((section === 'projects' && projectsAvailable) || (section === 'bots' && botsAvailable)) {
        setTab(section)
      }
    }
    const showRevealSection = (event: Event): void => {
      const detail = event instanceof CustomEvent ? event.detail : undefined
      const section =
        detail?.target?.type === 'sidebar-row' ? 'projects' : readSidebarRevealTarget().section
      if (section === 'bots' && detail?.beginRename) {
        // The editor takes focus as it mounts, so its panel must already be interactive.
        flushSync(() => selectRevealTab(section))
        return
      }
      selectRevealTab(section)
    }
    const showProjects = (): void => {
      if (projectsAvailable) {
        flushSync(() => setTab('projects'))
      }
    }
    const intent = retained?.current
    selectRevealTab(
      readPendingTab() ?? (intent && readRetainedBotsTarget(intent) ? 'bots' : undefined)
    )
    const unsubscribe = subscribeAppStoreKeys(
      ['pendingRevealWorktree', 'pendingRevealSidebarRow'],
      () => selectRevealTab(readPendingTab())
    )
    // Keep the displayed panel available when pointer input cancels a keyboard preview.
    const unsubscribePreview = subscribeSidebarKeyboardPreview((preview) => {
      if (preview) {
        selectRevealTab(preview.botEntryKey ? 'bots' : 'projects')
      }
    })
    window.addEventListener(FOCUS_SIDEBAR_PROJECTS_EVENT, showProjects)
    window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, showRevealSection)
    return () => {
      unsubscribe()
      unsubscribePreview()
      window.removeEventListener(FOCUS_SIDEBAR_PROJECTS_EVENT, showProjects)
      window.removeEventListener(
        SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
        showRevealSection
      )
    }
  }, [botsAvailable, projectsAvailable, retained])

  return (
    <Tabs
      data-sidebar-tabs-list=""
      className={cn('isolate min-h-30 flex-1', !visible && 'hidden')}
      value={tab}
      onValueChange={(value) => {
        const section = sections.find((candidate) => candidate === value)
        if (section) {
          setTab(section)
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
        {!projectsAvailable && panels.projects}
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
