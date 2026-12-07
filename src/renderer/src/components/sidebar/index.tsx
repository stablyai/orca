import React, { useEffect, useMemo } from 'react'
import { DndContext, pointerWithin } from '@dnd-kit/core'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import SidebarHeader from './chrome/SidebarHeader'
import SidebarNav from './chrome/SidebarNav'
import { ScopedWindowSidebarHost } from './chrome/TabWindowSidebarHost'
import { SidebarResizeSeam } from './chrome/SidebarResizeSeam'
export { WORKTREE_SIDEBAR_RESIZE_HANDLE_CLASS_NAME } from './chrome/SidebarResizeSeam'
import {
  isBotWindow,
  isProjectWindow,
  isSingleWorkspaceWindow,
  isTabWindow,
  useCurrentWindowProjectClaim
} from '@/lib/workspace/ownership/window-ownership-client'
import { setSidebarLiveWidth } from './chrome/sidebar-live-width'
import SetupScriptPromptCard from './setup-script-prompts/SetupScriptPromptCard'
import { SidebarUpdatePillGate } from './updates/SidebarUpdatePillGate'
import WorktreeList from './worktree-list/listing/WorktreeList'
import WslMovedProjectsSection from '../wsl-move/WslMovedProjectsSection'
import HiddenProjectsSection from './hidden-projects/HiddenProjectsSection'
import SidebarToolbar from './chrome/SidebarToolbar'
import WorkspaceKanbanDrawer from './workspace-board/surface/WorkspaceKanbanDrawer'
import type { VirtualizedScrollAnchor } from '@/lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { ActivityThreadCollapseContext } from '@/components/activity/thread-list/activity-thread-collapse-context'
import { useSidebarProjectDrop } from './project-admission/drop/useSidebarProjectDrop'
import { SidebarProjectDropOverlay } from './project-admission/drop/SidebarProjectDropOverlay'
import { useWorkspaceBoardPanel } from './workspace-board/surface/useWorkspaceBoardPanel'
import { useWorkspaceRevealBodyRedirect } from './worktree-list/navigation/use-workspace-reveal-body-redirect'
import { resolveLeftSidebarStyleVariables } from '@/app-shell/appearance/left-sidebar-appearance'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { lazyWithRetry } from '@/app-shell/startup/lazy-with-retry'
import { SidebarActivityBody } from './sidebar-activity-body'
import { LocalGitToolchainScanBanner } from '../repo/toolchain/LocalGitToolchainScanBanner'
import { SeveredTerminalDaemonBanner } from '../maintenance/terminal-daemon/SeveredTerminalDaemonBanner'
import { StalledTerminalDaemonBanner } from '../maintenance/terminal-daemon/StalledTerminalDaemonBanner'
import { WslSidebarAskSlot } from '../wsl-move/WslSidebarAskSlot'
import { SidebarBotsSplit, SidebarProjectsListSlot } from './SidebarBotsSplit'
import { SidebarContentViewport } from './SidebarContentViewport'
import {
  SidebarSectionDragOverlay,
  sidebarSectionDragModifiers,
  useSidebarSectionDragSensors
} from './SidebarSectionDragOverlay'
import { PROJECTS_SECTION_GROUP_KEY } from '../../../../shared/sidebar-list/sections/group-keys'
import { selectSidebarBotsShown } from './worktree-list/navigation/sidebar-keyboard-cycle-state'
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

const SidebarBotsSection = lazyWithRetry(() =>
  import('@/components/bots/SidebarBotsSection').then((module) => ({
    default: module.SidebarBotsSection
  }))
)

const AgentDashboardSidebarHost = lazyWithRetry(
  () => import('../dashboard/sidebar/AgentDashboardSidebarHost')
)
const BotDashboardSidebarHost = lazyWithRetry(() => import('../bots/dashboard/BotDashboardDrawer'))

const MIN_WIDTH = 220
const MAX_WIDTH = 500

type SidebarProps = {
  worktreeScrollOffsetRef: React.MutableRefObject<number>
  worktreeScrollAnchorRef: React.MutableRefObject<VirtualizedScrollAnchor>
}

function Sidebar({
  worktreeScrollOffsetRef,
  worktreeScrollAnchorRef
}: SidebarProps): React.JSX.Element {
  // Whether the list shows: collapsed on a rail page (rail on) while the saved choice stays.
  const sidebarOpen = useAppStore(selectWorkspaceListOpen)
  // Why the saved choice: a rail page only hides the rows (zero width, inert), so their drafts, open dialogs, sort
  // session and smart-sort latch survive the visit; only the user's own collapse unmounts them.
  const rowsMounted = useAppStoreKey('sidebarOpen')
  const hiddenByRailPage = useAppStore(selectRailPageHidesWorkspaceList)
  useRailPageListFocusRelease(hiddenByRailPage)
  const sidebarWidth = useAppStoreKey('sidebarWidth')
  const { setSidebarWidth, setAgentDashboardDrawerOpen, fetchAllWorktrees } = appStoreActions
  const repoCount = useAppStoreKey('repos', (s) => s.length)
  const startupWorktreeRefreshCompleted = useAppStoreKey('startupWorktreeRefreshCompleted')
  const settings = useAppStoreKey('settings')
  const projectScoped = isProjectWindow()
  const projectClaim = useCurrentWindowProjectClaim()
  const botScoped = isBotWindow()
  const tabWindow = isTabWindow()
  const workspaceScoped = isSingleWorkspaceWindow()
  const setScoped = projectScoped || botScoped || workspaceScoped
  const sidebarBody = useAppStoreKey('sidebarBody', (s) =>
    setScoped ? 'workspaces' : (s ?? 'workspaces')
  )
  const showAgentDashboard = !setScoped && settings?.experimentalAgentDashboardPopout === true
  // Frozen per profile at first load: new profiles get no Workspace board entry point at all.
  const workspaceBoardAvailable = isWorkspaceBoardAvailable(settings)
  // With the experimental Activity Center and app rail on, Activity is an inbox opened from the rail; it mounts only while open.
  const activityInbox = useAppStore((s) => !setScoped && selectActivityInboxEnabled(s))
  const agentDashboardDrawerOpen = useAppStoreKey('agentDashboardDrawerOpen')
  const botDashboardDrawerOpen = useAppStoreKey('botDashboardDrawerOpen')
  const agentReadFilter = useAppStoreKey('agentsReadFilter')
  const setAgentReadFilter = appStoreActions.setAgentsReadFilter
  const agentGroupBy = useAppStoreKey('agentsGroupBy')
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
  const statusBarVisible = useAppStoreKey('statusBarVisible')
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
    minWidth: MIN_WIDTH,
    maxWidth: MAX_WIDTH,
    deltaSign: 1,
    setWidth: setSidebarWidth,
    onDraftWidthChange: setSidebarLiveWidth
  })

  useWorkspaceRevealBodyRedirect(sidebarOpen && sidebarBody === 'agents')
  const projectsFirst = useAppStoreKey('sidebarProjectsFirst')
  const setProjectsFirst = appStoreActions.setSidebarProjectsFirst
  const sidebarSectionDragSensors = useSidebarSectionDragSensors()
  // One reading with the workspace shortcut, which must know a Projects fold applies before Bots mounts.
  const botsShown = useAppStore((s) => !setScoped && selectSidebarBotsShown(s))
  const drawerCoversSeam =
    workspaceBoardRenderedOpen ||
    (showAgentDashboard && agentDashboardDrawerOpen) ||
    (botsShown && botDashboardDrawerOpen)
  // Projects folds only when Bots is shown, so turning bots off always brings the list back.
  const projectsCollapsed = useAppStoreKey(
    'collapsedGroups',
    (collapsedGroups) => botsShown && collapsedGroups.has(PROJECTS_SECTION_GROUP_KEY)
  )
  const sidebarRef = React.useCallback(
    (node: HTMLDivElement | null) => {
      containerRef.current = node
      dropOwnerRef(!setScoped && sidebarOpen ? node : null)
      setWorkspaceListRegionPresent(node !== null)
    },
    [containerRef, dropOwnerRef, setScoped, sidebarOpen]
  )

  const botsSection = botsShown ? (
    <SidebarBotsSplit
      key="bots"
      projectsCollapsed={projectsCollapsed}
      projectsFirst={projectsFirst}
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
        projectScoped={projectScoped}
      />
      {!isPairedWebClientWindow() && (
        <>
          <SeveredTerminalDaemonBanner />
          <StalledTerminalDaemonBanner />
        </>
      )}
      {projectScoped ? null : (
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
      )}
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
          {projectsCollapsed || projectScoped ? null : <WslMovedProjectsSection />}
          {projectsCollapsed || projectScoped ? null : <HiddenProjectsSection />}
        </>
      )}
    </React.Fragment>
  )
  const sections = projectsFirst ? [projectsSection, botsSection] : [botsSection, projectsSection]

  return (
    <TooltipProvider>
      {/* Why: the handle lives outside the clipped sidebar so its outer half isn't cut off. */}
      <div className="relative flex min-h-0 flex-shrink-0 scrollbar-sleek-parent">
        <div
          ref={sidebarRef}
          data-sidebar-content-shell=""
          // Lets the app-rail shell fill the content panel's rounded corners with the tint (main.css).
          data-sidebar-tinted={leftSidebarStyle ? '' : undefined}
          id={WORKSPACE_LIST_REGION_ID}
          className="relative min-h-0 flex-shrink-0 bg-worktree-sidebar flex flex-col overflow-hidden"
          style={leftSidebarStyle}
          // Hidden rows stay mounted but out of the tab order, pointer and accessibility tree.
          inert={hiddenByRailPage || undefined}
          aria-hidden={hiddenByRailPage || undefined}
          {...(setScoped ? {} : dropHandlers)}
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
                <SidebarContentViewport>
                  {botScoped ? (
                    <React.Suspense fallback={null}>
                      <SidebarBotsSection onOpenBot={closeWorkspaceBoard} windowScoped />
                    </React.Suspense>
                  ) : workspaceScoped || projectScoped ? (
                    <ScopedWindowSidebarHost
                      isTab={tabWindow}
                      projectRepoId={projectClaim?.repoId}
                      onOpenBot={closeWorkspaceBoard}
                      worktreeScrollOffsetRef={worktreeScrollOffsetRef}
                      worktreeScrollAnchorRef={worktreeScrollAnchorRef}
                      workspaceBoardOpen={workspaceBoardOpen}
                      onWorktreeCardClick={closeWorkspaceBoard}
                      onWorkspaceBoardMenuOpenChange={setWorkspaceBoardMenuOpen}
                      onWorkspaceBoardDragPreviewStart={previewWorkspaceBoardFromDrag}
                      onWorkspaceBoardDragPreviewCommit={solidifyWorkspaceBoardFromDrag}
                      onWorkspaceBoardDragPreviewCancel={cancelWorkspaceBoardDragPreview}
                      projectsCollapseTarget={projectsCollapseTarget}
                      onProjectsCollapseTargetChange={setProjectsCollapseTarget}
                    />
                  ) : (
                    <>
                      {/* The inbox lists only what needs you; workspace search stays with Workspaces. */}
                      {activityInbox && sidebarBody === 'agents' ? null : (
                        <SidebarNav projectScoped={false} />
                      )}
                      {sections}
                    </>
                  )}
                </SidebarContentViewport>
                <SidebarSectionDragOverlay sidebarStyle={leftSidebarStyle} />
              </DndContext>

              {/* Popped-out windows omit setup prompts, update pills, and the bottom settings/footer bar. */}
              {setScoped ? null : (
                <div className="relative mt-auto shrink-0">
                  <SetupScriptPromptCard />
                  <SidebarUpdatePillGate />

                  <SidebarToolbar
                    workspaceBoardAvailable={workspaceBoardAvailable}
                    workspaceBoardOpen={workspaceBoardOpen}
                    workspaceBoardDragPreviewOpen={workspaceBoardDragPreviewOpen}
                    onWorkspaceBoardToggle={toggleWorkspaceBoard}
                    projectScoped={false}
                  />
                </div>
              )}
            </>
          )}

          {!setScoped && sidebarOpen && affordance.visible ? (
            <SidebarProjectDropOverlay affordance={affordance} />
          ) : null}
        </div>

        {sidebarOpen && (
          <SidebarResizeSeam drawerCoversSeam={drawerCoversSeam} onResizeStart={onResizeStart} />
        )}
      </div>

      <SidebarModalHost />
      {!setScoped && sidebarOpen ? (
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
      {botsEnabled ? (
        <React.Suspense fallback={null}>
          <BotDashboardSidebarHost
            boardShown={botsShown}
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
