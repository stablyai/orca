import { useCallback, useEffect, useState, type ReactNode } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import { SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'
import { readSidebarRevealTarget } from './sidebar-reveal-target-state'

type SectionTab = 'projects' | 'bots'
const TAB_STORAGE_KEY = 'orca.sidebar.sectionTab.v1'

function readSavedTab(): SectionTab {
  try {
    return localStorage.getItem(TAB_STORAGE_KEY) === 'bots' ? 'bots' : 'projects'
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

export function SidebarSectionTabs({
  projects,
  bots
}: Record<SectionTab, ReactNode>): React.JSX.Element {
  const t = useTranslate()
  const [tab, setTab] = useState(readSavedTab)

  const selectTab = useCallback((next: SectionTab): void => {
    setTab(next)
    saveTab(next)
  }, [])

  useEffect(() => {
    const showRevealSection = (event: Event): void => {
      const section =
        event instanceof CustomEvent && event.detail?.target?.type === 'sidebar-row'
          ? 'projects'
          : readSidebarRevealTarget().section
      if (section === 'projects' || section === 'bots') {
        selectTab(section)
      }
    }
    const unsubscribe = subscribeAppStoreKeys(
      ['pendingRevealWorktree', 'pendingRevealSidebarRow'],
      () => {
        const { pendingRevealWorktree, pendingRevealSidebarRow } = useAppStore.getState()
        if (pendingRevealWorktree || pendingRevealSidebarRow) {
          selectTab('projects')
        }
      }
    )
    window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, showRevealSection)
    return () => {
      unsubscribe()
      window.removeEventListener(
        SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT,
        showRevealSection
      )
    }
  }, [selectTab])

  return (
    <Tabs
      className="min-h-30 flex-1"
      value={tab}
      onValueChange={(value) => selectTab(value === 'bots' ? 'bots' : 'projects')}
    >
      <TabsList
        size="segmented"
        aria-label={t('settings.sidebarLayout.label', 'Sidebar layout')}
        className="mx-2 mt-2 w-auto shrink-0"
      >
        <TabsTrigger value="projects">{t('dashboard.sidebar.projects', 'Projects')}</TabsTrigger>
        <TabsTrigger value="bots">{t('bots.section.title', 'Bots')}</TabsTrigger>
      </TabsList>
      <div className="relative min-h-0 flex-1">
        {(['projects', 'bots'] as const).map((section) => (
          <div
            key={section}
            data-inactive={tab !== section ? '' : undefined}
            className="absolute inset-0 flex flex-col data-[inactive]:opacity-0"
          >
            <TabsContent
              value={section}
              forceMount
              inert={tab !== section}
              className="flex min-h-0 flex-col"
            >
              <div className="worktree-sidebar-scrollbar flex min-h-0 flex-1 flex-col overflow-y-auto">
                {section === 'projects' ? projects : bots}
              </div>
            </TabsContent>
          </div>
        ))}
      </div>
    </Tabs>
  )
}
