import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode
} from 'react'
import { flushSync } from 'react-dom'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import { cn } from '@/lib/class-names'
import { SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys, useAppStoreKey } from '@/store/use-app-store-keys'
import {
  readRetainedBotsTarget,
  createRetainedBotsReveal,
  RetainedBotsReveal
} from '@/components/bots/bots-sidebar-reveal-request'
import type { SidebarSection } from '../../../../shared/sidebar-section-order'
import { SidebarBotsSplit } from './SidebarBotsSplit'
import { readSidebarRevealTarget } from './sidebar-reveal-target-state'
import type { SavedThread } from './threads/thread-record'
import type { ThreadDeleteLookup } from './threads/use-delete-thread'
import { isPendingBotsReveal } from './worktree-list/navigation/bots-pending-reveal'
import { isPendingRevealOwnedOutsideProjects } from './worktree-list/navigation/pending-reveal-inputs'
import { FOCUS_SIDEBAR_PROJECTS_EVENT } from './worktree-list/navigation/focus-workspace-surface'
import { subscribeSidebarKeyboardPreview } from './worktree-list/navigation/sidebar-keyboard-cycle-state'

type ThreadHistory = {
  profile: string | null
  rows: Map<string, SavedThread>
  live?: Map<string, SavedThread>
}

function useThreadHistoryState(visible: boolean) {
  const profile = useAppStoreKey('activeOrcaProfileId')
  const [busy, setBusy] = useState(false)
  const pendingLaunchRef = useRef<AbortController | null>(null)
  const cancelLaunch = useCallback(() => {
    pendingLaunchRef.current?.abort()
    pendingLaunchRef.current = null
    setBusy(false)
  }, [])
  useEffect(() => cancelLaunch, [visible, profile, cancelLaunch])
  const [reopen] = useState(() => {
    let current: AbortController | null = null
    return {
      start: () => {
        current = new AbortController()
        return current
      },
      cancel: () => current?.abort()
    }
  })
  useEffect(() => reopen.cancel, [visible, profile, reopen])
  const [history, setHistory] = useState<ThreadHistory>(() => ({ profile: null, rows: new Map() }))
  const [loaded, setLoaded] = useState<string | null>(null)
  const [saves, setSaves] = useState<{ profile: string | null; row: SavedThread }[]>([])
  const [deleting, setDeleting] = useState<string | null>(null)
  const [latest] = useState(() => {
    let current: ThreadDeleteLookup | null = null
    return {
      get: () => current,
      set: (lookup: ThreadDeleteLookup | null) => {
        current = lookup
      }
    }
  })
  return {
    history,
    setHistory,
    loaded,
    setLoaded,
    saves,
    setSaves,
    deleting,
    setDeleting,
    latest,
    busy,
    setBusy,
    pendingLaunchRef,
    cancelLaunch,
    reopen
  }
}

const SidebarThreadHistory = createContext<ReturnType<typeof useThreadHistoryState> | null>(null)

export function useSidebarThreadHistory() {
  const state = useContext(SidebarThreadHistory)
  if (!state) {
    throw new Error('Thread history requires a sidebar history provider')
  }
  return state
}

function ThreadHistoryProvider({ children, visible }: { children: ReactNode; visible: boolean }) {
  const history = useThreadHistoryState(visible)
  return <SidebarThreadHistory.Provider value={history}>{children}</SidebarThreadHistory.Provider>
}

export function SidebarSections({
  panels,
  projectsCollapsed,
  projectsHidden,
  threadsVisible,
  order,
  rowsMounted,
  tabs
}: {
  panels: Record<SidebarSection, ReactNode>
  projectsCollapsed: boolean
  projectsHidden: boolean
  threadsVisible: boolean
  order: readonly SidebarSection[]
  rowsMounted: boolean
  tabs: readonly SidebarSection[]
}): ReactNode {
  const retainBots = Boolean(panels.bots)
  const retainedReveal = useMemo(
    () => (retainBots ? createRetainedBotsReveal() : null),
    [retainBots]
  )
  return (
    <ThreadHistoryProvider visible={threadsVisible}>
      <RetainedBotsReveal.Provider value={retainedReveal}>
        {tabs.length > 1 ? (
          <SidebarSectionTabs panels={panels} sections={tabs} visible={rowsMounted} />
        ) : (
          order.map((section) =>
            section === 'bots' && panels.bots ? (
              <SidebarBotsSplit
                key="bots"
                projectsCollapsed={projectsCollapsed}
                projectsHidden={projectsHidden}
                standalone={projectsHidden && !panels.threads}
                projectsFirst={order.indexOf('projects') < order.indexOf('bots')}
              >
                {panels.bots}
              </SidebarBotsSplit>
            ) : (
              panels[section]
            )
          )
        )}
      </RetainedBotsReveal.Provider>
    </ThreadHistoryProvider>
  )
}

const TAB_STORAGE_KEY = 'orca.sidebar.sectionTab.v1'

function readSavedTab(): SidebarSection {
  try {
    const saved = localStorage.getItem(TAB_STORAGE_KEY)
    return saved === 'bots' || saved === 'threads' ? saved : 'projects'
  } catch {
    return 'projects'
  }
}

function saveTab(tab: SidebarSection): void {
  try {
    localStorage.setItem(TAB_STORAGE_KEY, tab)
  } catch {
    // The selected tab still works when storage is unavailable.
  }
}

function readPendingTab(): SidebarSection | undefined {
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
  panels: Record<SidebarSection, ReactNode>
  sections: readonly SidebarSection[]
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
    const selectRevealTab = (section: SidebarSection | 'none' | undefined): void => {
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
    const intent = retained?.get()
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
