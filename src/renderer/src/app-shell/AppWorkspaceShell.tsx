import { memo, Suspense, useCallback, useRef } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { useTranslate } from '@/i18n/use-translate'
import { useAppStore } from '@/store/index'
import { usePluginViewCaptureStore } from '@/store/plugins/capture/plugin-view-capture'
import { useBotShareReceiveRequest } from '@/components/bots/sharing/bot-share-receive-open'
import { useHandToBotRequest } from '@/components/bots/hand-to-bot/hand-to-bot-open'
import { DiscordSetupMount } from '@/components/bots/discord/DiscordSetupMount'
import { SlackSetupMount } from '@/components/bots/slack/SlackSetupMount'
import { TelegramSetupMount } from '@/components/bots/telegram/TelegramSetupMount'
import { pendingCreationOpensNativeChat } from '@/lib/workspace/creation/pending-worktree-creation'
import { showsFloatingRightSidebarToggle } from '@/components/right-sidebar/visibility/right-sidebar-visibility'
import Sidebar from '../components/sidebar/index'
import { AppRail } from '../components/app-rail/AppRail'
import RightSidebar from '../components/right-sidebar/RightSidebar'
import { SharedBotPendingPage } from '../components/bots/SharedBotPendingPage'
import { RecoverableRenderErrorBoundary } from '../components/error-boundaries/RecoverableRenderErrorBoundary'
import { FloatingTerminalToggleButton } from '../components/floating-terminal/trigger/FloatingTerminalToggleButton'
import { TerminalWorkbenchContainer } from '../components/terminal/workbench/TerminalWorkbenchContainer'
import type { VirtualizedScrollAnchor } from '../lib/list-interaction/virtualized-scrolling/useVirtualizedScrollAnchor'
import { TitlebarLeftControls } from './chrome/TitlebarLeftControls'
import { AppShellLeftColumn } from './chrome/AppShellLeftColumn'
import { useTopDockedSidebarHeight } from './chrome/use-top-docked-sidebar-height'
import { useRailPageFocusRecovery } from './chrome/use-rail-page-focus-recovery'
import { RightSidebarToggle } from './chrome/RightSidebarToggle'
import { TitlebarMainStrip } from './chrome/TitlebarMainStrip'
import type { AppChromeLayout } from './chrome/use-app-chrome-layout'
import type { FloatingWorkspacePanelState } from '../components/floating-terminal/workspace/use-floating-workspace-panel'

// Skips the shell render each workspace switch causes; its props only change on toggle.
const MemoFloatingTerminalToggleButton = memo(FloatingTerminalToggleButton)

const Landing = lazy(() => import('../components/onboarding/landing/Landing'))
const WorktreeCreationPanel = lazy(
  () => import('../components/worktree-creation/WorktreeCreationPanel')
)
const PendingNativeChatCreation = lazy(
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
const HandToBotFlow = lazy(() =>
  import('../components/bots/hand-to-bot/HandToBotFlow').then((module) => ({
    default: module.HandToBotFlow
  }))
)
const BotTemplatesDialog = lazy(() => import('../components/bots/templates/BotTemplatesDialog'))
const BotShareReceiveFlow = lazy(() =>
  import('../components/bots/sharing/BotShareReceiveFlow').then((module) => ({
    default: module.BotShareReceiveFlow
  }))
)
const GitHubInstallMount = lazy(() =>
  import('../components/bots/github/GitHubInstallMount').then((module) => ({
    default: module.GitHubInstallMount
  }))
)
const Terminal = lazy(() => import('../components/terminal/workbench/Terminal'))

type WorktreeSidebarScrollRefs = {
  scrollOffsetRef: React.MutableRefObject<number>
  scrollAnchorRef: React.MutableRefObject<VirtualizedScrollAnchor>
}

function WorktreeSidebar({
  layout,
  scrollRefs,
  placement = 'left'
}: {
  layout: AppChromeLayout
  scrollRefs: WorktreeSidebarScrollRefs
  placement?: 'left' | 'top'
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
        placement={placement}
      />
    </RecoverableRenderErrorBoundary>
  )
}

// A chat-bound creation shows the chat itself, usable before its worktree exists.
function PendingCreationSurface(props: {
  creationId: string
  reserveCollapsedSidebarHeaderSpace: boolean
}): React.JSX.Element {
  const opensChat = useAppStore((s) => {
    const entry = s.pendingWorktreeCreations[props.creationId]
    return entry ? pendingCreationOpensNativeChat(entry) : false
  })
  return opensChat ? <PendingNativeChatCreation {...props} /> : <WorktreeCreationPanel {...props} />
}

function BotShareReceiveMount(): React.JSX.Element | null {
  const request = useBotShareReceiveRequest()
  return request ? (
    <Suspense fallback={null}>
      <BotShareReceiveFlow key={request.key} request={request} />
    </Suspense>
  ) : null
}

function BotTemplatesMount(): React.JSX.Element | null {
  const open = useAppStore((s) => s.activeModal === 'bot-templates')
  return open ? (
    <Suspense fallback={null}>
      <BotTemplatesDialog />
    </Suspense>
  ) : null
}

function HandToBotMount(): React.JSX.Element | null {
  const request = useHandToBotRequest()
  return request ? (
    <Suspense fallback={null}>
      <HandToBotFlow key={request.key} request={request} />
    </Suspense>
  ) : null
}

// Requests arrive through each dialog's own subscription, independently of page layout.
const BotDialogMounts = memo(function BotDialogMounts(): React.JSX.Element {
  return (
    <>
      <BotShareReceiveMount />
      <BotTemplatesMount />
      <HandToBotMount />
      <SlackSetupMount />
      <DiscordSetupMount />
      <TelegramSetupMount />
      <Suspense fallback={null}>
        <GitHubInstallMount />
      </Suspense>
    </>
  )
})

function ActivePage({ layout }: { layout: AppChromeLayout }): React.JSX.Element {
  const { activeView, hasActiveWorktree, activePendingCreationId, creationLayoutActive } = layout
  return (
    <>
      {activeView === 'settings' ? <Settings /> : null}
      {activeView === 'skills' ? <SkillsPage /> : null}
      {activeView === 'artifacts' ? <ArtifactsPage /> : null}
      {activeView === 'tasks' ? <TaskPage /> : null}
      {activeView === 'automations' ? <AutomationsPage /> : null}
      {activeView === 'activity' ? <ActivityPrototypePage /> : null}
      {activeView === 'space' ? <WorkspaceSpacePage /> : null}
      {activeView === 'mobile' ? <MobilePage /> : null}
      {activeView === 'plugins' ? <PluginsPage /> : null}
      <BotDialogMounts />
      {activeView === 'terminal' && creationLayoutActive && activePendingCreationId ? (
        <PendingCreationSurface
          creationId={activePendingCreationId}
          reserveCollapsedSidebarHeaderSpace={layout.leftTitlebarChromeLayout.isFloating}
        />
      ) : null}
      {activeView === 'terminal' &&
      !hasActiveWorktree &&
      !creationLayoutActive &&
      !layout.workspaceWindowMode &&
      !layout.botWindowMode ? (
        <Landing />
      ) : null}
    </>
  )
}

export function AppWorkspaceShell(props: {
  layout: AppChromeLayout
  floatingWorkspace: FloatingWorkspacePanelState
}): React.JSX.Element {
  const t = useTranslate()
  const { layout, floatingWorkspace } = props
  const sidebarOnTop = layout.leftSidebarPlacement === 'top'
  const titlebarLeftControls = <TitlebarLeftControls layout={layout} />
  const pageColumnRef = useRef<HTMLDivElement | null>(null)
  useRailPageFocusRecovery(pageColumnRef)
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

  // Without a docked left rail or open sidebar, inset the card's left edge so its rounded corners stay framed.
  const insetCardLeft =
    layout.appRailWidth === 0 &&
    !(layout.showSidebar && layout.sidebarOpen) &&
    layout.activeView !== 'settings'
  // With a docked rail and collapsed sidebar, keep the top 36px on the frame so traffic lights and left controls
  // never cross the card edge; the rounded card starts cleanly below the header row.
  const cardBelowHeader = layout.appRailWidth > 0 && layout.leftTitlebarChromeLayout.isFloating
  // Keep the workspace panel flush against the open right sidebar's 1px seam instead of separating them.
  const connectedToRightSidebar = layout.showRightSidebarControls && layout.rightSidebarOpen
  const topDockActive = sidebarOnTop && layout.showSidebar && layout.sidebarOpen
  const topDock = useTopDockedSidebarHeight(topDockActive)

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
                // keep their x across the switch; untinted, because the list itself is not on screen.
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
          <div
            ref={topDock.containerRef}
            style={topDock.style}
            className={
              topDockActive
                ? 'relative flex flex-col flex-1 min-h-0 overflow-hidden'
                : 'flex flex-row flex-1 min-h-0 overflow-hidden'
            }
          >
            <AppShellLeftColumn
              placement={topDockActive ? 'top' : 'left'}
              layout={layout}
              titlebarLeftControls={titlebarLeftControls}
              rail={
                <AppRail
                  listVisible={layout.showSidebar && layout.sidebarOpen}
                  style={layout.leftSidebarStyle}
                  orientation={topDockActive ? 'horizontal' : 'vertical'}
                />
              }
              list={
                <WorktreeSidebar
                  layout={layout}
                  scrollRefs={sidebarScrollRefs}
                  placement={topDockActive ? 'top' : 'left'}
                />
              }
            />
            {topDockActive ? (
              <div
                role="separator"
                aria-orientation="horizontal"
                aria-label="Resize top sidebar"
                className="absolute inset-x-0 z-20 h-2 -mt-1 cursor-row-resize"
                style={{ top: 'var(--top-sidebar-height)' }}
                onMouseDown={topDock.onResizeStart}
              />
            ) : null}
            <div
              className="flex flex-col flex-1 min-w-0 min-h-0 overflow-hidden"
              data-workspace-shell-content=""
              data-shell-card-inset-left={insetCardLeft ? '' : undefined}
              data-shell-card-below-header={cardBelowHeader ? '' : undefined}
              data-shell-card-right-connected={connectedToRightSidebar ? '' : undefined}
              data-shell-card-settings={layout.activeView === 'settings' ? '' : undefined}
            >
              {/* Every page sits under the top bar; window controls and board sheets rely on it. */}
              {layout.stackedSidebarOpen ? (
                <div className="titlebar">{titlebarMainStrip}</div>
              ) : null}
              {/* Why: overflow-clip (not hidden) so focus or scrollIntoView can't scroll the frame and expose a strip below the page. */}
              <div className="relative flex flex-1 min-w-0 min-h-0 overflow-clip">
                {/* Match the open sidebar header’s alignment to prevent toggle jitter. */}
                {showsFloatingRightSidebarToggle(layout) && (
                  <div
                    className="absolute top-0 z-10 flex h-(--app-header-height) items-center"
                    style={
                      {
                        // Why: --window-controls-width keeps the toggle clear of the fixed window-controls overlay (138px on custom chrome, 0px otherwise); no internal spacer — one would cover the pane-actions Ellipsis button with an unclickable div.
                        right: 'var(--window-controls-width)',
                        WebkitAppRegion: 'no-drag'
                      } as React.CSSProperties
                    }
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
                          title={t('auto.App.5a9519aef0', 'The workspace workbench hit an error.')}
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
                      <ActivePage layout={layout} />
                    </RecoverableRenderErrorBoundary>
                  </Suspense>
                  <SharedBotPendingPage />
                </div>
              </div>
            </div>
          </div>
        </div>
        {/* Retain the shell for stable layout while heavy panels disconnect; tasks can unmount it. */}
        {layout.showRightSidebarControls ? (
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
