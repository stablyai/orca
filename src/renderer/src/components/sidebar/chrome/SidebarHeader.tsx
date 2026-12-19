import React, { Suspense, useId } from 'react'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { useAppStore } from '@/store/index'
import { useTranslate } from '@/i18n/use-translate'
import { SidebarHeaderActions } from './sidebar-header-actions'
import { SidebarSectionHeader } from '../SidebarSectionHeader'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../../shared/sidebar-list/sections/group-keys'
import { Button } from '@/components/ui/button'
import { Popover, PopoverAnchor } from '@/components/ui/popover'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { Bell, ChevronsUpDown, FolderTree, MessagesSquare, Activity } from 'lucide-react'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger
} from '@/components/ui/dropdown-menu'
import { useSidebarBodyTitles } from './sidebar-view-titles'
import { cn } from '@/lib/class-names'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { useLatchedOpen } from '@/app-shell/root-surfaces/use-latched-open'
import { appStoreActions } from '@/store/actions'

const LazyAgentsSidebarIntroPopoverContent = lazyWithRetry(
  () =>
    import('./AgentsSidebarIntroPopoverContent').then((module) => ({
      default: module.AgentsSidebarIntroPopoverContent
    })),
  { reloadKey: 'agents-sidebar-intro-popover-content' }
)

type SidebarHeaderProps = {
  /** Rail on: Activity opens from the rail, so the header has no bell and is titled Activity while it shows. */
  activityInbox?: boolean
  activityBadgeTarget?: React.Ref<HTMLSpanElement>
  /** Receives the activity summary ("Needs You: 3") while the bell's tooltip is open. */
  activityTooltipTarget?: React.Ref<HTMLSpanElement>
  onWorkspaceBoardMenuOpenChange: (open: boolean) => void
  activityOptionsTarget?: React.Ref<HTMLDivElement>
  /** Rail on: Activity portals its row count here, after the title. */
  activityCountTarget?: React.Ref<HTMLSpanElement>
  /** Only with Bots present in main, or in popped-out windows where the header stays visible when folded. */
  collapsible?: boolean
  /** Enables dragging to reorder top-level sections; defaults to `collapsible`. */
  reorderable?: boolean
  /** Omit top margin when sitting directly under a popped-out window toolbar. */
  flushTop?: boolean
  projectsCollapseTarget?: React.Ref<HTMLDivElement>
  /** True inside a project window: fixes + creation to this project. */
  projectScoped?: boolean
  /** True inside a popped-out workspace or project window: hides app-wide controls (Activity bell, Add project). */
  windowScoped?: boolean
}

const SidebarHeader = React.memo(function SidebarHeader({
  activityInbox = false,
  activityBadgeTarget,
  activityTooltipTarget,
  onWorkspaceBoardMenuOpenChange,
  activityOptionsTarget,
  activityCountTarget,
  collapsible = false,
  reorderable,
  flushTop = false,
  projectsCollapseTarget,
  projectScoped = false,
  windowScoped = false
}: SidebarHeaderProps) {
  const t = useTranslate()
  const scopedWindow = projectScoped || windowScoped
  const sidebarBody = useAppStoreKey('sidebarBody', (sidebarBody) =>
    scopedWindow ? 'workspaces' : (sidebarBody ?? 'workspaces')
  )
  const groupBy = useAppStoreKey('groupBy')
  const setSidebarBody = appStoreActions.setSidebarBody
  const updateSettings = appStoreActions.updateSettings
  const sidebarView = useAppStoreKey('sidebarView')
  const chooseSidebarView = appStoreActions.chooseSidebarView
  const titles = useSidebarBodyTitles()
  const agentsViewActive = sidebarBody === 'agents'
  const activityBadgeId = useId()
  const agentsSidebarIntroShown = useAppStoreKey(
    'settings',
    (settings) => settings?.agentsSidebarIntroShown === true
  )
  const migratedFromExperimental = useAppStoreKey(
    'settings',
    (settings) => settings?.agentsSidebarMigratedFromExperimental === true
  )
  const introTitleId = useId()
  const introDescriptionId = useId()
  // Existing users who opted into the former Experimental Agents view get one explanation.
  const introOpen =
    migratedFromExperimental && !agentsSidebarIntroShown && !activityInbox && !scopedWindow
  const hasOpenedIntro = useLatchedOpen(introOpen)
  const acknowledgeIntro = React.useCallback(() => {
    void updateSettings?.({ agentsSidebarIntroShown: true })
  }, [updateSettings])
  const sectionCollapsible = collapsible && sidebarBody !== 'conversations'
  const projectsCollapsed = useAppStoreKey(
    'collapsedGroups',
    (collapsedGroups) => sectionCollapsible && collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY)
  )
  const toggleCollapsedGroup = useAppStore((s) => s.toggleCollapsedGroup)
  const sectionId = groupBy === 'repo' ? 'projects' : 'workspaces'
  const inboxShowing = activityInbox && agentsViewActive
  const sidebarTitle = inboxShowing ? t('appRail.activity', 'Activity') : titles[sidebarBody]
  const activityLabel = t(
    agentsViewActive ? 'dashboard.sidebar.closeActivity' : 'dashboard.sidebar.openActivity',
    agentsViewActive ? 'Turn off activity view' : 'View activity'
  )

  const fold = sectionCollapsible
    ? {
        collapsed: projectsCollapsed,
        label: projectsCollapsed
          ? t('sidebar.projectsSection.expand', 'Expand {{title}}', { title: sidebarTitle })
          : t('sidebar.projectsSection.collapse', 'Collapse {{title}}', {
              title: sidebarTitle
            }),
        onToggle: () => toggleCollapsedGroup(PROJECTS_SECTION_GROUP_KEY)
      }
    : undefined

  return (
    <SidebarSectionHeader
      title={sidebarTitle}
      sectionId={inboxShowing ? 'activity' : sectionId}
      reorderable={reorderable ?? collapsible}
      flushTop={flushTop}
      fold={fold}
      titleControl={
        inboxShowing ? undefined : (
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <Button
                variant="ghost"
                size="xs"
                // relative lifts the trigger above the header's full-width fold button.
                className="relative min-w-0"
                data-sidebar-section-title={
                  sidebarBody === 'conversations'
                    ? 'sessions'
                    : sidebarBody === 'agents'
                      ? 'activity'
                      : sectionId
                }
              >
                {/* Truncate localized titles because fixed-width actions cannot shrink inside the short header row. */}
                <span className="truncate font-semibold text-muted-foreground/80">
                  {sidebarTitle}
                </span>
                <ChevronsUpDown aria-hidden="true" className="size-3 text-muted-foreground/80" />
              </Button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start">
              <DropdownMenuItem onSelect={() => chooseSidebarView('workspaces')}>
                <FolderTree />
                {titles.workspaces}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => chooseSidebarView('conversations')}>
                <MessagesSquare />
                {titles.conversations}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => setSidebarBody('agents')}>
                <Activity />
                {titles.agents}
              </DropdownMenuItem>
            </DropdownMenuContent>
          </DropdownMenu>
        )
      }
      tourTarget={groupBy === 'repo' && !inboxShowing ? 'projects-collapse-all' : undefined}
      // WorktreeList portals the collapse-all toggle here; it owns the rendered project rows.
      titleAccessory={
        <div
          ref={projectsCollapseTarget}
          className="relative flex shrink-0 items-center empty:hidden"
        />
      }
      summary={
        inboxShowing ? (
          <span ref={activityCountTarget} className="flex shrink-0 items-center empty:hidden" />
        ) : undefined
      }
      actions={
        <SidebarHeaderActions
          onWorkspaceBoardMenuOpenChange={onWorkspaceBoardMenuOpenChange}
          conversationNavigation={sidebarBody === 'conversations'}
          agentsViewActive={agentsViewActive}
          inboxShowing={inboxShowing}
          activityOptionsTarget={activityOptionsTarget}
          projectScoped={projectScoped}
          windowScoped={scopedWindow}
          activityBell={
            activityInbox || scopedWindow ? null : (
              <Popover
                open={introOpen}
                onOpenChange={(open) => {
                  if (!open) {
                    acknowledgeIntro()
                  }
                }}
              >
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span className="inline-flex shrink-0">
                      <PopoverAnchor asChild>
                        <Button
                          type="button"
                          variant="ghost-muted"
                          size="icon-xs"
                          className={cn(
                            'relative',
                            agentsViewActive &&
                              'bg-foreground/10 text-foreground hover:bg-foreground/15 dark:hover:bg-foreground/15'
                          )}
                          aria-label={activityLabel}
                          aria-pressed={agentsViewActive}
                          aria-describedby={activityBadgeId}
                          onClick={() => setSidebarBody(agentsViewActive ? sidebarView : 'agents')}
                        >
                          <Bell className="size-3.5" />
                          <span
                            id={activityBadgeId}
                            ref={activityBadgeTarget}
                            className="pointer-events-none absolute inset-0"
                          />
                        </Button>
                      </PopoverAnchor>
                    </span>
                  </TooltipTrigger>
                  <TooltipContent side="bottom" sideOffset={6}>
                    {activityLabel}
                    <span ref={activityTooltipTarget} className="block empty:hidden" />
                  </TooltipContent>
                </Tooltip>
                {hasOpenedIntro ? (
                  <Suspense fallback={null}>
                    <LazyAgentsSidebarIntroPopoverContent
                      introTitleId={introTitleId}
                      introDescriptionId={introDescriptionId}
                      onAcknowledge={acknowledgeIntro}
                    />
                  </Suspense>
                ) : null}
              </Popover>
            )
          }
        />
      }
    />
  )
})

export default SidebarHeader
