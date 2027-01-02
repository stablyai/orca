import { usePromptHistoryOptOut } from '@/components/native-chat/prompt-history/use-prompt-history-opt-out'
import { useSavedStartPages } from '@/components/start-page/saved-start-pages'
import { StartPage } from '@/app-shell/workspace-creation/start-page-preload'
import { startsNewWorkspaceByDefault } from '#shared/settings/unified-sidebar-view'
import { buildProjectWindowComposerModalData } from '@/lib/workspace/creation/project-window-create-target'
import { windowUsesUnifiedSidebar } from '@/lib/sidebar-section-visibility'
import { useAppStore } from '@/store'
import {
  NO_START_PAGES,
  selectStartPageShown,
  shownStartPage,
  type StartPages,
  warmStartPageId
} from '@/store/slices/ui/start-page-state'
import { appStoreActions } from '@/store/actions'
import { memo, Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { lazyWithLocalRetry, lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStoreFields, useAppStoreKey, useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import { pendingCreationOpensNativeChat } from '@/lib/workspace/creation/pending-worktree-creation'
import { showsFloatingRightSidebarToggle } from '@/store/slices/right-sidebar/right-sidebar-visibility'
import { RightSidebar } from '@/components/right-sidebar/right-sidebar-preload'
import { loadTerminalWorkbench } from '../components/terminal/workbench/terminal-workbench-loader'
import { withTerminalWebglPrime } from '@/lib/pane-manager/terminal-rendering/terminal-webgl-chunk-prime'
import { StartPageSidebarTour } from '../components/contextual-tours/StartPageSidebarTour'
import Sidebar from '../components/sidebar/index'
import { UnifiedThreads } from '../components/sidebar/threads/unified/sections'
import { isSecondaryAppWindow } from '@/lib/workspace/ownership/window-ownership-identity'
import { AppRail } from '../components/app-rail/AppRail'
import { RecoverableRenderErrorBoundary } from '../components/error-boundaries/RecoverableRenderErrorBoundary'
import { PinnedWebsitesHost } from '../components/websites/PinnedWebsitesHost'
import { FloatingTerminalToggleButton } from '../components/floating-terminal/trigger/FloatingTerminalToggleButton'
import { TerminalWorkbenchContainer } from '../components/terminal/workbench/TerminalWorkbenchContainer'
import type { VirtualizedScrollAnchor } from '../lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import {
  BotDialogMounts,
  RightSidebarLazyHost,
  SharedBotPendingPageHost
} from './AppWorkspaceShellLazyHosts'
import { TitlebarLeftControls } from './chrome/TitlebarLeftControls'
import { AppShellLeftColumn } from './chrome/AppShellLeftColumn'
import { useHiddenPanelFocusReturn } from '@/components/tab-group/use-hidden-panel-focus-return'
import { useWorkspaceSwitchFocus } from '@/components/tab-group/use-workspace-switch-focus'
import { useRailPageFocusRecovery } from './chrome/use-rail-page-focus-recovery'
import { RightSidebarToggle } from './chrome/RightSidebarToggle'
import { TitlebarMainStrip } from './chrome/TitlebarMainStrip'
import type { AppChromeLayout } from './chrome/use-app-chrome-layout'
import type { LeftSidebarStyleVariables } from './appearance/left-sidebar-appearance'
import type { FloatingWorkspacePanelState } from '../components/floating-terminal/workspace/use-floating-workspace-panel'
import { FleetPageGate } from '../components/fleet/FleetPageGate'

// Skips the shell render each workspace switch causes; its props only change on toggle.
const MemoFloatingTerminalToggleButton = memo(FloatingTerminalToggleButton)

const Landing = lazy(() => import('../components/onboarding/landing/Landing'))
const WorktreeCreationPanel = lazy(
  () => import('../components/worktree-creation/WorktreeCreationPanel')
)
const PendingNativeChatCreation = lazyWithLocalRetry(
  () => import('../components/worktree-creation/PendingNativeChatCreation')
)
const TaskPage = lazy(() => import('../components/task-page/TaskPage'))
const AutomationsPage = lazy(() => import('../components/automations/AutomationsPage'))
const ActivityPrototypePage = lazy(() => import('../components/activity/ActivityPrototypePage'))
const Settings = lazy(() => import('../components/settings/Settings'))
const SkillsPage = lazy(() => import('../components/skills/SkillsPage'))
const ArtifactsPage = lazy(() => import('../components/artifacts/ArtifactsPage'))
const WorkspaceSpacePage = lazy(() => import('../components/workspace-space/WorkspaceSpacePage'))
const MobilePage = lazy(() => import('../components/mobile/MobilePage'))
const PluginsPage = lazy(() => import('../components/plugins/PluginsPage'))
const Terminal = lazy(withTerminalWebglPrime(loadTerminalWorkbench))

type WorktreeSidebarScrollRefs = {
  scrollOffsetRef: React.MutableRefObject<number>
  scrollAnchorRef: React.MutableRefObject<VirtualizedScrollAnchor>
}

function WorktreeSidebar({
  layout,
  scrollRefs
}: {
  layout: AppChromeLayout
  scrollRefs: WorktreeSidebarScrollRefs
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <RecoverableRenderErrorBoundary
      boundaryId="sidebar.worktrees"
      surface="sidebar"
      resetKey={layout.activeView}
      title={t('auto.App.1468601e7b', 'The workspace list hit an error.')}
      description={
        layout.leftTitlebarChromeLayout.shouldMount
          ? t(
              'auto.App.bdc71dddc9',
              'The active workspace remains open. Retry the list or switch views.'
            )
          : t(
              'auto.App.cba0fafda5',
              'The active page remains open. Retry the list or switch views.'
            )
      }
    >
      <Sidebar
        worktreeScrollOffsetRef={scrollRefs.scrollOffsetRef}
        worktreeScrollAnchorRef={scrollRefs.scrollAnchorRef}
      />
    </RecoverableRenderErrorBoundary>
  )
}

// A chat-bound creation shows the chat itself, usable before its worktree exists.
function PendingCreationSurface(props: {
  creationId: string
  reserveCollapsedSidebarHeaderSpace: boolean
}): React.JSX.Element {
  const opensChat = useAppStoreKey('pendingWorktreeCreations', (pendingWorktreeCreations) => {
    const entry = pendingWorktreeCreations[props.creationId]
    return entry ? pendingCreationOpensNativeChat(entry) : false
  })
  return opensChat ? (
    <PendingNativeChatCreation fallback={null} {...props} />
  ) : (
    <WorktreeCreationPanel {...props} />
  )
}

function SkillsPageRoute(): React.JSX.Element | null {
  const available = useAppStoreKey('settings', (settings) => settings?.skillsPageAvailable)
  // A paired browser can change hosts while the page is open or in navigation history.
  useEffect(() => {
    if (available === false) {
      appStoreActions.closeSkillsPage()
    }
  }, [available])
  return available ? <SkillsPage /> : null
}

const selectMounts = (pages: StartPages) => pages

function openLandingStartPage(): void {
  const state = useAppStore.getState()
  if (state.settings?.experimentalUnifiedSidebar !== true || selectStartPageShown(state)) {
    return
  }
  const projectData = buildProjectWindowComposerModalData(state, 'unknown')
  if (projectData) {
    state.openStartPage(projectData)
    return
  }
  const startsWorkspace = state.repos.length > 0 && startsNewWorkspaceByDefault(state.settings)
  state.openStartPage(
    startsWorkspace
      ? { startsWorkspace: true, reopenAnyDraft: true, telemetrySource: 'unknown' }
      : { telemetrySource: 'unknown' }
  )
}

function ActivePage({
  layout,
  unifiedSidebar
}: {
  layout: AppChromeLayout
  unifiedSidebar: boolean
}): React.JSX.Element {
  const { activeView, activePendingCreationId, creationLayoutActive } = layout
  const startPages = useAppStoreKeyWhen(unifiedSidebar, 'startPages', selectMounts, NO_START_PAGES)
  const warmPageId = warmStartPageId(startPages)
  const startPageShown = activeView === 'terminal' && shownStartPage(startPages) !== undefined
  // An instant folder create shows no loader; a page opened under it would keep its workspace from opening.
  const creating = useAppStoreFields(
    ['activePendingCreationId', 'pendingWorktreeCreations'],
    ({ activePendingCreationId: id, pendingWorktreeCreations }) =>
      id !== null && pendingWorktreeCreations[id]?.status === 'creating'
  )
  const showLandingStartPage = unifiedSidebar && layout.showLanding && !creating
  useLayoutEffect(() => {
    if (showLandingStartPage) {
      openLandingStartPage()
    }
  }, [showLandingStartPage])
  useSavedStartPages(unifiedSidebar)
  usePromptHistoryOptOut()
  return (
    <>
      {activeView === 'settings' ? <Settings /> : null}
      {activeView === 'skills' ? <SkillsPageRoute /> : null}
      {activeView === 'artifacts' ? <ArtifactsPage /> : null}
      {activeView === 'tasks' ? <TaskPage /> : null}
      {activeView === 'automations' ? <AutomationsPage /> : null}
      {activeView === 'activity' ? <ActivityPrototypePage /> : null}
      {activeView === 'space' ? <WorkspaceSpacePage /> : null}
      {activeView === 'mobile' ? <MobilePage /> : null}
      {activeView === 'fleet' ? <FleetPageGate /> : null}
      {activeView === 'plugins' ? <PluginsPage /> : null}
      <BotDialogMounts />
      {windowUsesUnifiedSidebar(unifiedSidebar) && startPageShown ? <StartPageSidebarTour /> : null}
      {startPages.map((page) =>
        page.resting ? null : (
          // Not Suspense: React would hold the page back 300 ms, losing what is typed meanwhile.
          <StartPage.WithFallback
            key={page.id}
            fallback={null}
            page={page.shown && !startPageShown ? { ...page, shown: false } : page}
            rests={!page.shown && page.id !== warmPageId}
            showsSetupIssues={unifiedSidebar && layout.nothingOpen}
            reserveCollapsedSidebarHeaderSpace={layout.leftTitlebarChromeLayout.isFloating}
          />
        )
      )}
      {activeView === 'terminal' &&
      creationLayoutActive &&
      activePendingCreationId &&
      !startPageShown ? (
        <PendingCreationSurface
          creationId={activePendingCreationId}
          reserveCollapsedSidebarHeaderSpace={layout.leftTitlebarChromeLayout.isFloating}
        />
      ) : null}
      {layout.showLanding && !unifiedSidebar ? <Landing /> : null}
    </>
  )
}

// Separate edge strips avoid a full-card z-15 ::after Overlap compositor layer above WebGL canvases.
function ShellCardHairline(): React.JSX.Element {
  return (
    <>
      <span aria-hidden="true" data-shell-card-hairline="top" />
      <span aria-hidden="true" data-shell-card-hairline="bottom" />
      <span aria-hidden="true" data-shell-card-hairline="left" />
      <span aria-hidden="true" data-shell-card-hairline="right" />
    </>
  )
}

export function AppWorkspaceShell(props: {
  layout: AppChromeLayout
  floatingWorkspace: FloatingWorkspacePanelState
}): React.JSX.Element {
  const t = useTranslate()
  const { layout, floatingWorkspace } = props
  const unifiedSidebar = useAppStoreKey(
    'settings',
    (settings) => settings?.experimentalUnifiedSidebar === true
  )
  const titlebarLeftControls = <TitlebarLeftControls layout={layout} />
  const pageColumnRef = useRef<HTMLDivElement | null>(null)
  useRailPageFocusRecovery(pageColumnRef)
  useHiddenPanelFocusReturn()
  useWorkspaceSwitchFocus()
  const titlebarMainStrip = <TitlebarMainStrip layout={layout} />
  // Keep scroll memory above sidebar view remounts to preserve list position.
  const scrollOffsetRef = useRef(0)
  const scrollAnchorRef = useRef<VirtualizedScrollAnchor>(null)
  const sidebarScrollRefs = { scrollOffsetRef, scrollAnchorRef }
  const { setOpenWithFocus } = floatingWorkspace
  // `orca plugin shot` captures the right sidebar, which the parked launcher floats over.
  const capturingPluginShot = usePluginViewCaptureStore((s) => s.capturing)
  const toggleFloatingWorkspace = useCallback(
    () => setOpenWithFocus((open) => !open),
    [setOpenWithFocus]
  )

  const leftListOpen = layout.showSidebar && layout.sidebarOpen
  // Without a docked left rail or open sidebar, inset the card's left edge so its rounded corners stay framed.
  const insetCardLeft =
    layout.appRailWidth === 0 && !leftListOpen && layout.activeView !== 'settings'
  const cardLeftTint: LeftSidebarStyleVariables | undefined =
    leftListOpen && layout.leftSidebarStyle
      ? { '--shell-card-left-tint': layout.leftSidebarStyle['--worktree-sidebar'] }
      : undefined
  // With a docked rail and collapsed sidebar, keep the top 36px on the frame so traffic lights and left controls
  // never cross the card edge; the rounded card starts cleanly below the header row.
  const cardBelowHeader = layout.appRailWidth > 0 && layout.leftTitlebarChromeLayout.isFloating
  // Keep the workspace panel flush against the open right sidebar's 1px seam instead of separating them.
  const connectedToRightSidebar = layout.showRightSidebarControls && layout.rightSidebarOpen
  // Defer fetching RightSidebar until opened, then retain it when closed so plugin panels survive toggles.
  const [hasOpenedRightSidebar, setHasOpenedRightSidebar] = useState(layout.rightSidebarOpen)
  if (layout.rightSidebarOpen && !hasOpenedRightSidebar) {
    setHasOpenedRightSidebar(true)
  }
  const shouldMountRightSidebar =
    layout.showRightSidebarControls && (layout.rightSidebarOpen || hasOpenedRightSidebar)

  return (
    // Avoid active-worktree reset keys that remount whole surfaces during wake.
    <RecoverableRenderErrorBoundary
      boundaryId="app.workspace-shell"
      surface="workspace-shell"
      resetKey={layout.activeView}
      title={t('auto.App.df1d56bf87', 'The workspace shell hit an error.')}
      description={t(
        'auto.App.8504ddf267',
        'The app is still running. Retry the shell or use the menu to report the crash details.'
      )}
    >
      {/* With or without the rail, the frame draws one card around the panes (main.css [data-shell-card]) so tabs
          and sidebar look the same either way; the content column paints nothing of its own. */}
      <div
        className="app-shell-frame flex flex-row flex-1 min-h-0 overflow-hidden"
        data-shell-card=""
        data-unified-sidebar={unifiedSidebar ? '' : undefined}
        data-sidebar-layout={windowUsesUnifiedSidebar(unifiedSidebar) ? 'unified' : 'classic'}
        data-shell-card-no-status-bar={layout.statusBarShown === false ? '' : undefined}
        data-workspace-window={layout.workspaceWindowMode ? '' : undefined}
        data-bot-window={layout.botWindowMode ? '' : undefined}
      >
        {/* Keep the non-workspace titlebar from spanning the right sidebar. */}
        <div className="flex flex-col flex-1 min-w-0 min-h-0">
          {/* Workspace tab groups reach the top; other pages retain the titlebar. */}
          {!layout.leftTitlebarChromeLayout.shouldMount ? (
            <div className="titlebar">
              <div
                className="flex items-center shrink-0 mr-2"
                // Why: a rail page lays the left segment out as Workspaces does for the saved state, so Back/Forward
                // keep their x across the switch.
                style={
                  layout.listHiddenByRailPage && layout.savedSidebarOpen
                    ? {
                        width: layout.appRailWidth + layout.sidebarWidth,
                        alignSelf: 'stretch',
                        marginRight: 0
                      }
                    : undefined
                }
              >
                {titlebarLeftControls}
              </div>
              {titlebarMainStrip}
            </div>
          ) : null}
          <div className="flex flex-row flex-1 min-h-0 overflow-hidden">
            {unifiedSidebar && !isSecondaryAppWindow() ? <UnifiedThreads /> : null}
            <AppShellLeftColumn
              layout={layout}
              titlebarLeftControls={titlebarLeftControls}
              rail={<AppRail listVisible={leftListOpen} style={layout.leftSidebarStyle} />}
              list={<WorktreeSidebar layout={layout} scrollRefs={sidebarScrollRefs} />}
            />
            {/* Keeps the card's frame-colored shadow off the sidebar (main.css). */}
            <div className="flex flex-1 min-w-0 min-h-0 overflow-clip" data-shell-card-slot="">
              <div
                className="flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden"
                data-workspace-shell-content=""
                data-shell-card-inset-left={insetCardLeft ? '' : undefined}
                data-shell-card-below-header={cardBelowHeader ? '' : undefined}
                data-shell-card-right-connected={connectedToRightSidebar ? '' : undefined}
                data-shell-card-settings={layout.activeView === 'settings' ? '' : undefined}
                data-shell-card-page={layout.terminalWorkbenchVisible ? undefined : ''}
                style={cardLeftTint}
              >
                {/* Every page sits under the top bar; window controls and board sheets rely on it. */}
                {layout.stackedSidebarOpen ? (
                  <div className="titlebar">{titlebarMainStrip}</div>
                ) : null}
                {/* Why: overflow-clip (not hidden) so focus or scrollIntoView can't scroll the frame and expose a strip below the page. */}
                <div className="relative flex flex-1 min-w-0 min-h-0 overflow-clip">
                  {/* Use the window edge and account for the open header's bottom border. */}
                  {showsFloatingRightSidebarToggle(layout) && (
                    <div
                      data-window-controls-inset=""
                      className="fixed top-0 right-(--window-controls-width) z-10 flex h-(--app-header-height) items-center pb-px right-sidebar-header-no-drag"
                    >
                      <RightSidebarToggle />
                    </div>
                  )}
                  <div
                    ref={pageColumnRef}
                    data-app-page-column=""
                    // Isolate non-workspace pages so sticky headers stay below the rail, sidebar handles, and floating panels.
                    className={
                      layout.terminalWorkbenchVisible
                        ? 'relative flex flex-1 min-w-0 min-h-0 flex-col'
                        : 'relative isolate flex flex-1 min-w-0 min-h-0 flex-col'
                    }
                  >
                    {layout.shouldMountTerminalWorkbench ? (
                      <TerminalWorkbenchContainer isVisible={layout.terminalWorkbenchVisible}>
                        <Suspense fallback={null}>
                          <RecoverableRenderErrorBoundary
                            boundaryId="terminal.workbench"
                            surface="terminal-workbench"
                            resetKey="terminal"
                            title={t(
                              'auto.App.5a9519aef0',
                              'The workspace workbench hit an error.'
                            )}
                            description={t(
                              'auto.App.98d4ea2823',
                              'Terminal, browser, or editor rendering failed in this workspace. Retry to remount it.'
                            )}
                          >
                            <Terminal />
                          </RecoverableRenderErrorBoundary>
                        </Suspense>
                      </TerminalWorkbenchContainer>
                    ) : null}
                    <Suspense fallback={null}>
                      <RecoverableRenderErrorBoundary
                        boundaryId={`page.${layout.activeView}`}
                        surface="page"
                        resetKey={layout.activeView}
                        title={t('auto.App.b7a714db1e', 'This page hit an error.')}
                        description={t(
                          'auto.App.03a14f6b5b',
                          'Retry the page or navigate to another Orca surface.'
                        )}
                      >
                        <ActivePage layout={layout} unifiedSidebar={unifiedSidebar} />
                      </RecoverableRenderErrorBoundary>
                    </Suspense>
                    <PinnedWebsitesHost />
                    <SharedBotPendingPageHost />
                  </div>
                </div>
                <ShellCardHairline />
              </div>
            </div>
          </div>
        </div>
        {/* Retain the shell for stable layout while heavy panels disconnect; tasks can unmount it. */}
        {shouldMountRightSidebar ? (
          <RightSidebarLazyHost layout={layout}>
            <RecoverableRenderErrorBoundary
              boundaryId="right-sidebar"
              surface="right-sidebar"
              resetKey={
                layout.rightSidebarTab === 'explorer'
                  ? `${layout.rightSidebarTab}:${layout.rightSidebarExplorerView}`
                  : layout.rightSidebarTab
              }
              title={t('auto.App.ed6b168d00', 'The right sidebar hit an error.')}
              description={t(
                'auto.App.8d1e160ed1',
                'Retry the sidebar or switch tabs to reload this surface.'
              )}
            >
              <RightSidebar />
            </RecoverableRenderErrorBoundary>
          </RightSidebarLazyHost>
        ) : null}
        {/* Why: outside the content column so the parked launcher stays above the right sidebar too; hide while Settings is shown (unless open) so it never covers Settings switches. */}
        {floatingWorkspace.showToggleButton &&
        !capturingPluginShot &&
        (layout.activeView !== 'settings' || floatingWorkspace.open) ? (
          <MemoFloatingTerminalToggleButton
            open={floatingWorkspace.open}
            onToggle={toggleFloatingWorkspace}
          />
        ) : null}
      </div>
    </RecoverableRenderErrorBoundary>
  )
}
