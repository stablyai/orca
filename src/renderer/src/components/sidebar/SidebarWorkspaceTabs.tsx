import { useEffect, type ReactNode } from 'react'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store'
import { SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT } from '@/lib/workspace/navigation/scroll-to-current-workspace-status'
import { SidebarContentViewport } from './SidebarContentViewport'
import { readSidebarRevealTarget } from './sidebar-reveal-target-state'

export function SidebarWorkspaceTabs({
  bots,
  projects
}: {
  bots: ReactNode
  projects: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const selected = useAppStore((s) => s.sidebarWorkspaceTab)
  const setSelected = useAppStore((s) => s.setSidebarWorkspaceTab)

  useEffect(() => {
    const revealTab = (event: Event) => {
      const detail: unknown = event instanceof CustomEvent ? event.detail : undefined
      const target =
        typeof detail === 'object' && detail !== null && 'target' in detail ? detail.target : null
      // Explicit project rows already select Projects through revealSidebarRow.
      if (
        typeof target === 'object' &&
        target !== null &&
        'type' in target &&
        target.type === 'sidebar-row'
      ) {
        return
      }
      const { section } = readSidebarRevealTarget()
      if (
        (section === 'bots' || section === 'projects') &&
        section !== useAppStore.getState().sidebarWorkspaceTab
      ) {
        setSelected(section)
      }
    }
    window.addEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, revealTab)
    return () =>
      window.removeEventListener(SCROLL_TO_CURRENT_WORKSPACE_REVEAL_REQUEST_EVENT, revealTab)
  }, [setSelected])

  return (
    <Tabs
      value={selected}
      onValueChange={(value) => {
        if (value === 'bots' || value === 'projects') {
          setSelected(value)
        }
      }}
      className="min-h-0 flex-1"
    >
      <TabsList
        size="segmented"
        className="mx-2 w-auto shrink-0"
        aria-label={t('dashboard.sidebar.workspaces', 'Workspaces')}
      >
        <TabsTrigger value="bots">{t('bots.section.title', 'Bots')}</TabsTrigger>
        <TabsTrigger value="projects">{t('dashboard.sidebar.projects', 'Projects')}</TabsTrigger>
      </TabsList>
      {/* Both lists keep their dimensions so their scroll containers and virtualizers keep position. */}
      <div className="relative min-h-0 flex-1">
        <TabsContent
          value="bots"
          forceMount
          inert={selected !== 'bots'}
          className="absolute inset-0 flex flex-col data-[state=inactive]:invisible"
        >
          <SidebarContentViewport>{bots}</SidebarContentViewport>
        </TabsContent>
        <TabsContent
          value="projects"
          forceMount
          inert={selected !== 'projects'}
          className="absolute inset-0 flex flex-col data-[state=inactive]:invisible"
        >
          <SidebarContentViewport>{projects}</SidebarContentViewport>
        </TabsContent>
      </div>
    </Tabs>
  )
}
