import React, { useEffect, useMemo } from 'react'
import {
  DndContext,
  MouseSensor,
  TouchSensor,
  pointerWithin,
  useSensor,
  useSensors
} from '@dnd-kit/core'
import { useAppStore } from '@/store/index'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import SidebarHeader from './chrome/SidebarHeader'
import SidebarNav from './chrome/SidebarNav'
import { setSidebarLiveWidth } from './chrome/sidebar-live-width'
import WorktreeList from './worktree-list/listing/WorktreeList'
import WslMovedProjectsSection from '../wsl-move/WslMovedProjectsSection'
import HiddenProjectsSection from './hidden-projects/HiddenProjectsSection'
import { SidebarFooter } from './SidebarFooter'
import {
  SIDEBAR_MIN_WIDTH,
  SIDEBAR_MAX_WIDTH,
  WORKTREE_SIDEBAR_RESIZE_HANDLE_CLASS_NAME,
  WORKTREE_SIDEBAR_RESIZE_HANDLE_UNDER_DRAWER_CLASS_NAME,
  sidebarSectionDragModifiers
} from './sidebar-layout-constants'
import WorkspaceKanbanDrawer from './workspace-board/surface/WorkspaceKanbanDrawer'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { cn } from '@/lib/class-names'
import { FolderPlus, Loader2 } from 'lucide-react'
import { ActivityThreadCollapseContext } from '@/components/activity/thread-list/activity-thread-collapse-context'
import { useSidebarProjectDrop } from './project-admission/drop/useSidebarProjectDrop'
import { useWorkspaceBoardPanel } from './workspace-board/surface/useWorkspaceBoardPanel'
import { useWorkspaceRevealBodyRedirect } from './worktree-list/navigation/use-workspace-reveal-body-redirect'
import { resolveLeftSidebarStyleVariables } from '@/app-shell/appearance/left-sidebar-appearance'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { SidebarActivityBody } from './sidebar-activity-body'
import { LocalGitToolchainScanBanner } from '../repo/toolchain/LocalGitToolchainScanBanner'
import { SeveredTerminalDaemonBanner } from '../maintenance/terminal-daemon/SeveredTerminalDaemonBanner'
import { StalledTerminalDaemonBanner } from '../maintenance/terminal-daemon/StalledTerminalDaemonBanner'
import { WslSidebarAskSlot } from '../wsl-move/WslSidebarAskSlot'
import { SidebarBotsSplit, SidebarProjectsListSlot } from './SidebarBotsSplit'
import { SidebarContentViewport } from './SidebarContentViewport'
import { SidebarTopBand } from './SidebarTopBand'
import { SidebarSectionDragOverlay } from './SidebarSectionDragOverlay'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import { useBotsEnabled } from '@/lib/bot-catalog'
import { selectActivityInboxEnabled } from '@/lib/activity-center-enabled'
import { StartupWorktreeRefreshStatus } from './worktree-list/listing/StartupWorktreeRefreshStatus'
import { WorktreeCardsIntroNotice } from './workspace-card/template/WorktreeCardsIntroNotice'
import {
  selectRailPageHidesWorkspaceList,
  selectWorkspaceListOpen,
  WORKSPACE_LIST_REGION_ID
} from '@/components/app-rail/app-rail-layout'
import { useRailPageListFocusRelease } from '@/components/app-rail/rail-page-list-focus-loss'
import { setWorkspaceListRegionPresent } from '@/components/app-rail/workspace-list-region-presence'
import { SidebarModalHost } from './SidebarModalHost'
import { isWorkspaceBoardAvailable } from '../../../../shared/settings/workspace-board-availability'
import { appStoreActions } from '@/store/actions'
import { AgentDashboardSidebarHost, SidebarBotsSection } from './sidebar-lazy-surfaces'

type SidebarProps = {
  worktreeScrollOffsetRef: React.MutableRefObject<number>
  worktreeScrollAnchorRef: React.MutableRefObject<VirtualizedScrollAnchor>
  /** 'top' fills a fixed-height strip above the content instead of a full-height left panel. */
  placement?: 'left' | 'top'
}

function Sidebar({
  worktreeScrollOffsetRef,
  worktreeScrollAnchorRef,
  placement = 'left'
}: SidebarProps): React.JSX.Element {
  // Whether the list shows: collapsed on a rail page (rail on) while the saved choice stays.
  const sidebarOpen = useAppStore(selectWorkspaceListOpen)
  // Why the saved choice: a rail page only hides the rows (zero width, inert), so their drafts, open dialogs, sort
  // session and smart-sort latch survive the visit; only the user's own collapse unmounts them.
  const rowsMounted = useAppStore((s) => s.sidebarOpen)
  const hiddenByRailPage = useAppStore(selectRailPageHidesWorkspaceList)
  useRailPageListFocusRelease(hiddenByRailPage)
  const sidebarWidth = useAppStore((s) => s.sidebarWidth)
  const setSidebarWidth = appStoreActions.setSidebarWidth
  const repoCount = useAppStore((s) => s.repos.length)
  const botsEnabled = useBotsEnabled()
  const startupWorktreeRefreshCompleted = useAppStore((s) => s.startupWorktreeRefreshCompleted)
  const settings = useAppStore((s) => s.settings)
  const sidebarBody = useAppStore((s) => s.sidebarBody ?? 'workspaces')
  const showAgentDashboard = settings?.experimentalAgentDashboardPopout === true
  // Frozen per profile at first load: new profiles get no Workspace board entry point at all.
  const workspaceBoardAvailable = isWorkspaceBoardAvailable(settings)
  // With the experimental Activity Center and app rail on, Activity is an inbox opened from the rail; it mounts only while open.
  const activityInbox = useAppStore(selectActivityInboxEnabled)
  const agentDashboardDrawerOpen = useAppStore((s) => s.agentDashboardDrawerOpen)
  const setAgentDashboardDrawerOpen = appStoreActions.setAgentDashboardDrawerOpen
  const agentReadFilter = useAppStore((s) => s.agentsReadFilter)
  const setAgentReadFilter = appStoreActions.setAgentsReadFilter
  const agentGroupBy = useAppStore((s) => s.agentsGroupBy)
  const setAgentGroupBy = appStoreActions.setAgentsGroupBy
  const [agentQuery, setAgentQuery] = React.useState('')
  const [agentOptionsTarget, setAgentOptionsTarget] = React.useState<HTMLDivElement | null>(null)
  const [activityCountTarget, setActivityCountTarget] = React.useState<HTMLSpanElement | null>(null)
  const [projectsCollapseTarget, setProjectsCollapseTarget] = React.useState<HTMLDivElement | null>(
    null
  )
  const [agentBadgeTarget, setAgentBadgeTarget] = React.useState<HTMLSpanElement | null>(null)
  const [agentBadgeTooltipTarget, setAgentBadgeTooltipTarget] =
    React.useState<HTMLSpanElement | null>(null)
  const agentsScrollTopRef = React.useRef(0)
  // Retain collapse state and scroll geometry across Agents-list unmounts.
  const [agentsCollapsedGroupKeys, setAgentsCollapsedGroupKeys] = React.useState<
    ReadonlySet<string>
  >(() => new Set())
  const agentsCollapseState = useMemo(
    () => ({
      collapsedGroupKeys: agentsCollapsedGroupKeys,
      onToggleGroupCollapse: (groupKey: string) =>
        setAgentsCollapsedGroupKeys((prev) => {
          const next = new Set(prev)
          if (next.has(groupKey)) {
            next.delete(groupKey)
          } else {
            next.add(groupKey)
          }
          return next
        })
    }),
    [agentsCollapsedGroupKeys]
  )
  const fetchAllWorktrees = appStoreActions.fetchAllWorktrees
  const statusBarVisible = useAppStore((s) => s.statusBarVisible)
  const leftSidebarStyle = useMemo(() => resolveLeftSidebarStyleVariables(settings), [settings])
  const { dropOwnerRef, dropHandlers, affordance } = useSidebarProjectDrop()
  const {
    workspaceBoardOpen,
    workspaceBoardRenderedOpen,
    workspaceBoardDragPreviewOpen,
    workspaceBoardMenuOpen,
    toggleWorkspaceBoard,
    handleWorkspaceBoardOpenChange,
    setWorkspaceBoardMenuOpen,
    closeWorkspaceBoard,
    previewWorkspaceBoardFromDrag,
    solidifyWorkspaceBoardFromDrag,
    cancelWorkspaceBoardDragPreview
  } = useWorkspaceBoardPanel()

  const previousRepoCountRef = React.useRef(repoCount)
  useEffect(() => {
    const repoCountChanged = previousRepoCountRef.current !== repoCount
    previousRepoCountRef.current = repoCount
    // Why: App owns the initial all-host scan; partial startup catalogs must not trigger broad scans or stale-state purges.
    if (startupWorktreeRefreshCompleted && repoCountChanged && repoCount > 0) {
      void fetchAllWorktrees()
    }
  }, [repoCount, startupWorktreeRefreshCompleted, fetchAllWorktrees])

  useEffect(() => {
    if (!sidebarOpen && workspaceBoardRenderedOpen) {
      closeWorkspaceBoard()
    }
  }, [closeWorkspaceBoard, sidebarOpen, workspaceBoardRenderedOpen])

  useEffect(() => {
    if (!showAgentDashboard && agentDashboardDrawerOpen) {
      setAgentDashboardDrawerOpen(false)
    }
  }, [agentDashboardDrawerOpen, setAgentDashboardDrawerOpen, showAgentDashboard])

  const { containerRef, onResizeStart } = useSidebarResize<HTMLDivElement>({
    isOpen: sidebarOpen,
    width: sidebarWidth,
    minWidth: SIDEBAR_MIN_WIDTH,
    maxWidth: SIDEBAR_MAX_WIDTH,
    deltaSign: 1,
    setWidth: setSidebarWidth,
    onDraftWidthChange: setSidebarLiveWidth,
    // The top band spans the window, so its list never keeps the saved column width.
    applyRenderedSize:
      placement === 'top'
        ? (container) => {
            container.style.width = '100%'
          }
        : undefined
  })

  const drawerCoversSeam =
    workspaceBoardRenderedOpen || (showAgentDashboard && agentDashboardDrawerOpen)

  useWorkspaceRevealBodyRedirect(sidebarOpen && sidebarBody === 'agents')
  const projectsFirst = useAppStore((s) => s.sidebarProjectsFirst)
  const setProjectsFirst = appStoreActions.setSidebarProjectsFirst
  const sidebarSectionDragSensors = useSensors(
    useSensor(MouseSensor, { activationConstraint: { distance: 4 } }),
    useSensor(TouchSensor, { activationConstraint: { delay: 200, tolerance: 6 } })
  )
  const botsShown = sidebarBody !== 'agents' && botsEnabled
  // Projects folds only when Bots is shown, so turning bots off always brings the list back.
  const projectsCollapsed = useAppStore(
    (s) => botsShown && s.collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY)
  )
  const sidebarRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node
      dropOwnerRef(sidebarOpen ? node : null)
      setWorkspaceListRegionPresent(node !== null)
    },
    [containerRef, dropOwnerRef, sidebarOpen]
  )

  const botsSection = botsShown ? (
    <SidebarBotsSplit
      key="bots"
      projectsCollapsed={projectsCollapsed}
      projectsFirst={projectsFirst}
      fillHeight={placement === 'top'}
    >
      <React.Suspense fallback={null}>
        <SidebarBotsSection onOpenBot={closeWorkspaceBoard} reorderable />
      </React.Suspense>
    </SidebarBotsSplit>
  ) : null
  const projectsSection = (
    <React.Fragment key="projects">
      <SidebarHeader
        activityInbox={activityInbox}
        activityBadgeTarget={setAgentBadgeTarget}
        activityTooltipTarget={setAgentBadgeTooltipTarget}
        onWorkspaceBoardMenuOpenChange={setWorkspaceBoardMenuOpen}
        activityOptionsTarget={setAgentOptionsTarget}
        activityCountTarget={setActivityCountTarget}
        collapsible={botsShown}
        projectsCollapseTarget={setProjectsCollapseTarget}
      />
      {!isPairedWebClientWindow() && (
        <>
          <SeveredTerminalDaemonBanner />
          <StalledTerminalDaemonBanner />
        </>
      )}
      <React.Suspense
        fallback={sidebarBody === 'agents' ? <div className="min-h-0 flex-1" /> : null}
      >
        <ActivityThreadCollapseContext.Provider value={agentsCollapseState}>
          <SidebarActivityBody
            inbox={activityInbox}
            active={sidebarBody === 'agents'}
            readFilter={agentReadFilter}
            setReadFilter={setAgentReadFilter}
            groupBy={agentGroupBy}
            setGroupBy={setAgentGroupBy}
            query={agentQuery}
            setQuery={setAgentQuery}
            optionsTarget={agentOptionsTarget}
            countTarget={activityCountTarget}
            badgeTarget={agentBadgeTarget}
            badgeTooltipTarget={agentBadgeTooltipTarget}
            scrollTopRef={agentsScrollTopRef}
          />
        </ActivityThreadCollapseContext.Provider>
      </React.Suspense>
      {sidebarBody !== 'agents' && (
        <>
          {projectsCollapsed ? null : (
            <>
              <LocalGitToolchainScanBanner />
              <WslSidebarAskSlot />
              <StartupWorktreeRefreshStatus />
              <WorktreeCardsIntroNotice />
            </>
          )}
          <SidebarProjectsListSlot botsShown={botsShown} collapsed={projectsCollapsed}>
            <WorktreeList
              scrollOffsetRef={worktreeScrollOffsetRef}
              scrollAnchorRef={worktreeScrollAnchorRef}
              workspaceBoardOpen={workspaceBoardOpen}
              onWorktreeCardClick={closeWorkspaceBoard}
              // Omitted callbacks fall back to the no-op that turns the drag-to-board preview off.
              {...(workspaceBoardAvailable
                ? {
                    onWorkspaceBoardDragPreviewStart: previewWorkspaceBoardFromDrag,
                    onWorkspaceBoardDragPreviewCommit: solidifyWorkspaceBoardFromDrag,
                    onWorkspaceBoardDragPreviewCancel: cancelWorkspaceBoardDragPreview
                  }
                : {})}
              projectsCollapseTarget={projectsCollapseTarget}
            />
          </SidebarProjectsListSlot>
          {projectsCollapsed ? null : <WslMovedProjectsSection />}
          {projectsCollapsed ? null : <HiddenProjectsSection />}
        </>
      )}
    </React.Fragment>
  )
  const navContent = activityInbox && sidebarBody === 'agents' ? null : <SidebarNav />
  const footer = (
    <SidebarFooter
      workspaceBoardAvailable={workspaceBoardAvailable}
      workspaceBoardOpen={workspaceBoardOpen}
      workspaceBoardDragPreviewOpen={workspaceBoardDragPreviewOpen}
      onWorkspaceBoardToggle={toggleWorkspaceBoard}
    />
  )

  return (
    <TooltipProvider>
      {/* Why: the handle lives outside the clipped sidebar so its outer half isn't cut off. */}
      <div
        className={cn(
          'relative flex min-h-0 flex-shrink-0 scrollbar-sleek-parent',
          placement === 'top' && 'h-full w-full'
        )}
      >
        <div
          ref={sidebarRef}
          data-sidebar-content-shell=""
          // Lets the app-rail shell fill the content panel's rounded corners with the tint (main.css).
          data-sidebar-tinted={leftSidebarStyle ? '' : undefined}
          id={WORKSPACE_LIST_REGION_ID}
          className={cn(
            'relative min-h-0 flex-shrink-0 bg-worktree-sidebar flex flex-col overflow-hidden',
            placement === 'top' && 'h-full w-full'
          )}
          style={leftSidebarStyle}
          // Hidden rows stay mounted but out of the tab order, pointer and accessibility tree.
          inert={hiddenByRailPage || undefined}
          aria-hidden={hiddenByRailPage || undefined}
          {...dropHandlers}
        >
          {rowsMounted && (
            <>
              <DndContext
                sensors={sidebarSectionDragSensors}
                modifiers={sidebarSectionDragModifiers}
                collisionDetection={pointerWithin}
                onDragEnd={({ active, over }) => {
                  if (botsShown && over && active.id !== over.id) {
                    setProjectsFirst(!projectsFirst)
                  }
                }}
              >
                {placement === 'top' ? (
                  <SidebarTopBand
                    nav={navContent}
                    bots={botsSection}
                    projects={projectsSection}
                    footer={footer}
                    projectsFirst={projectsFirst}
                  />
                ) : (
                  <SidebarContentViewport>
                    {/* The inbox lists only what needs you; workspace search stays with Workspaces. */}
                    {navContent}
                    {projectsFirst
                      ? [projectsSection, botsSection]
                      : [botsSection, projectsSection]}
                  </SidebarContentViewport>
                )}
                <SidebarSectionDragOverlay sidebarStyle={leftSidebarStyle} />
              </DndContext>

              {/* mt-auto keeps the toolbar at the bottom when both sections are folded and nothing grows. */}
              {placement === 'top' ? null : (
                <div className="relative mt-auto shrink-0">{footer}</div>
              )}
            </>
          )}

          {sidebarOpen && affordance.visible ? (
            <div
              className={cn(
                'pointer-events-none absolute inset-2 z-20 flex flex-col items-center justify-center gap-1.5 rounded-md border bg-worktree-sidebar-accent/95 px-4 text-center text-worktree-sidebar-accent-foreground shadow-xs',
                affordance.tone === 'blocked'
                  ? 'border-destructive/70'
                  : 'border-worktree-sidebar-ring/70'
              )}
            >
              {affordance.tone === 'busy' ? (
                <Loader2 className="size-5 animate-spin text-muted-foreground" />
              ) : (
                <FolderPlus className="size-5 text-muted-foreground" />
              )}
              <div className="text-sm font-medium">{affordance.label}</div>
              <div className="text-xs text-muted-foreground">{affordance.description}</div>
            </div>
          ) : null}
        </div>

        {sidebarOpen && placement === 'left' && (
          <div
            data-sidebar-resize-handle=""
            // No highlight on hover or drag: the resize cursor is the only cue.
            className={cn(
              WORKTREE_SIDEBAR_RESIZE_HANDLE_CLASS_NAME,
              drawerCoversSeam && WORKTREE_SIDEBAR_RESIZE_HANDLE_UNDER_DRAWER_CLASS_NAME
            )}
            onMouseDown={onResizeStart}
          />
        )}
      </div>

      <SidebarModalHost />
      {sidebarOpen ? (
        <WorkspaceKanbanDrawer
          leftSidebarStyle={leftSidebarStyle}
          open={workspaceBoardRenderedOpen}
          statusBarVisible={statusBarVisible}
          dragPreview={workspaceBoardDragPreviewOpen}
          preserveOpenForMenu={workspaceBoardMenuOpen}
          onOpenChange={handleWorkspaceBoardOpenChange}
          onMenuOpenChange={setWorkspaceBoardMenuOpen}
        />
      ) : null}
      {showAgentDashboard ? (
        <React.Suspense fallback={null}>
          <AgentDashboardSidebarHost
            sidebarOpen={sidebarOpen}
            workspaceBoardOpen={workspaceBoardOpen}
            closeWorkspaceBoard={closeWorkspaceBoard}
            leftSidebarStyle={leftSidebarStyle}
            statusBarVisible={statusBarVisible}
          />
        </React.Suspense>
      ) : null}
    </TooltipProvider>
  )
}

export default React.memo(Sidebar)
