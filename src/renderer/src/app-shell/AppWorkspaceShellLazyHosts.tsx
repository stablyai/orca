import { memo, Suspense, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { lazyWithRetry as lazy } from '@/app-shell/startup/lazy-with-retry'
import { Button } from '@/components/ui/button'
import { RightSidebar } from '@/components/right-sidebar/right-sidebar-preload'
import {
  useRightSidebarActivityBot,
  useRightSidebarActivityItems
} from '@/components/right-sidebar/activity-bar/use-right-sidebar-activity-items'
import { useRightSidebarTabSelection } from '@/components/right-sidebar/activity-bar/use-right-sidebar-tab-routing'
import { preloadRightSidebarPanel } from '@/components/right-sidebar/right-sidebar-panel-loaders'
import { useSharedBotPendingBot } from '@/lib/shared-bot-pending-open'
import { useViewOnlyBotPage, viewOnlyBotPageLeftKeyboard } from '@/lib/view-only-bot-page'
import { selectPendingCreationShown } from '@/lib/workspace/creation/worktree-creation-surface'
import { useAppStoreFields, useAppStoreKey } from '@/store/use-app-store-keys'
import { cn } from '@/lib/class-names'
import { appStoreActions } from '@/store/actions'
import { useTranslate } from '@/i18n/use-translate'
import { useSidebarResize } from '@/hooks/useSidebarResize'
import { SidebarToggleIcon } from '@/components/icons/SidebarToggleIcon'
import { keepPaneFocusPressProps } from '@/lib/overlay-interaction/focus-keeping-press'
import { useBotShareReceiveRequest } from '@/components/bots/sharing/bot-share-receive-open'
import { useHandToBotRequest } from '@/components/bots/hand-to-bot/hand-to-bot-open'
import { useSendTaskToBotRequest } from '@/components/bots/send-to-bot/send-task-to-bot-open'
import { SlackSetupMount } from '@/components/bots/slack/SlackSetupMount'
import { DiscordSetupMount } from '@/components/bots/discord/DiscordSetupMount'
import { PluginSetupMount } from '@/components/bots/plugin-chat/PluginSetupMount'
import { AccountLinkMount } from '@/components/bots/connectors/AccountLinkMount'
import { TeamsSetupMount } from '@/components/bots/teams/TeamsSetupMount'
import { TelegramSetupMount } from '@/components/bots/telegram/TelegramSetupMount'
import { SharedBotPendingPage } from '@/components/bots/sharing/SharedBotPendingPage'
import { LazyBotNowProbe } from '@/components/bots/needs-you/LazyBotNowProbe'
import { returnFocusToFrontPane } from '@/components/start-page/start-page-focus'
import {
  clampRightSidebarPanelWidth,
  computeMaxRightSidebarPanelWidth,
  RIGHT_SIDEBAR_MIN_WIDTH,
  selectRightSidebarActivityBarWidth
} from '@/components/right-sidebar/layout/right-sidebar-width'
import { RightSidebarPanelCard } from '@/components/right-sidebar/layout/right-sidebar-panel-card'
import {
  RightSidebarResizeHandle,
  useWidthReadout
} from '@/components/right-sidebar/layout/right-sidebar-resize-handle'
import {
  getRightSidebarTabLabel,
  RightSidebarPanelLoadingState
} from '@/components/right-sidebar/RightSidebarPanelLoadingState'
import type { AppChromeLayout } from './chrome/use-app-chrome-layout'
import { useGitHubInstallMountWanted } from '@/lib/bots/connectors/bot-github-install-presence'
import type { Bot } from '#shared/bot-types'

const HandToBotFlow = lazy(() =>
  import('../components/bots/hand-to-bot/HandToBotFlow').then((module) => ({
    default: module.HandToBotFlow
  }))
)
const SendTaskToBotFlow = lazy(() =>
  import('../components/bots/send-to-bot/SendTaskToBotFlow').then((module) => ({
    default: module.SendTaskToBotFlow
  }))
)
const BotTemplatesDialog = lazy(() => import('../components/bots/templates/BotTemplatesDialog'))
const BotShareReceiveFlow = lazy(() =>
  import('../components/bots/sharing/BotShareReceiveFlow').then((module) => ({
    default: module.BotShareReceiveFlow
  }))
)
const ViewOnlyBotPage = lazy(() =>
  import('../components/bots/view-only/ViewOnlyBotPage').then((module) => ({
    default: module.ViewOnlyBotPage
  }))
)
const GitHubInstallMount = lazy(() =>
  import('../components/bots/github/GitHubInstallMount').then((module) => ({
    default: module.GitHubInstallMount
  }))
)

function BotShareReceiveMount(): React.JSX.Element | null {
  const request = useBotShareReceiveRequest()
  return request ? (
    <Suspense fallback={null}>
      <BotShareReceiveFlow key={request.key} request={request} />
    </Suspense>
  ) : null
}

function BotTemplatesMount(): React.JSX.Element | null {
  const open = useAppStoreKey('activeModal', (activeModal) => activeModal === 'bot-templates')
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

function SendTaskToBotMount(): React.JSX.Element | null {
  const request = useSendTaskToBotRequest()
  return request ? (
    <Suspense fallback={null}>
      <SendTaskToBotFlow key={request.key} request={request} />
    </Suspense>
  ) : null
}

/** Inside the Suspense, so a page that never loaded returns nothing. */
function OpenViewOnlyBotPage({ bot }: { bot: Bot }): React.JSX.Element {
  // The workspace it covered does not take the keyboard back by itself; a start page does.
  useEffect(
    () => () => {
      if (!viewOnlyBotPageLeftKeyboard()) {
        returnFocusToFrontPane()
      }
    },
    []
  )
  return <ViewOnlyBotPage bot={bot} />
}

/** The page of a bot this person may only view, in place of whatever is open. */
export function ViewOnlyBotPageHost(): React.JSX.Element | null {
  const bot = useViewOnlyBotPage()
  return bot ? (
    <div className="absolute inset-0 z-[5] flex flex-col bg-background" data-view-only-bot-page="">
      <Suspense fallback={null}>
        <OpenViewOnlyBotPage key={`${bot.hostId} ${bot.id}`} bot={bot} />
      </Suspense>
    </div>
  ) : null
}

/** Share the exact eager pending page and loading cue with fixtures so cold shared-bot opens never cover the page with a blank layer. */
export function SharedBotPendingPageHost(): React.JSX.Element | null {
  return <SharedBotPendingPage />
}

/**
 * Eager lightweight right-sidebar chrome shown while the full RightSidebar chunk resolves:
 * keeps header drag region, close button, resize handle, and panel-specific loading state interactive.
 */
function RightSidebarLoadingFallback({
  layout,
  onResizingChange,
  onRetry
}: {
  layout: Pick<AppChromeLayout, 'appRailWidth' | 'showSidebar' | 'sidebarOpen' | 'sidebarWidth'>
  onResizingChange?: (resizing: boolean) => void
  onRetry?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const savedWidth = useAppStoreKey('rightSidebarWidth')
  const bot = useRightSidebarActivityBot(true)
  const items = useRightSidebarActivityItems({ rightSidebarOpen: true, bot })
  const { effectiveTab } = useRightSidebarTabSelection(items)
  const pendingBot = useSharedBotPendingBot()
  const creatingWorktree = useAppStoreFields(
    ['activeView', 'activePendingCreationId', 'pendingWorktreeCreations', 'startPages'],
    selectPendingCreationShown
  )
  const panel = pendingBot ? 'bot-chats' : creatingWorktree ? null : effectiveTab
  const hasWorkspace = useAppStoreKey('activeWorktreeId', (id) => id !== null)
  const isFolderWorkspace = items.activeFolderWorkspaceKey !== null
  useEffect(() => {
    if (panel && !onRetry && (panel !== 'explorer' || hasWorkspace)) {
      preloadRightSidebarPanel(panel, isFolderWorkspace)
    }
  }, [hasWorkspace, isFolderWorkspace, onRetry, panel])
  const activityBarPosition = useAppStoreKey('activityBarPosition')
  const setRightSidebarWidth = appStoreActions.setRightSidebarWidth
  const toggleRightSidebar = appStoreActions.toggleRightSidebar
  const activityBarWidth = selectRightSidebarActivityBarWidth({ activityBarPosition })
  const leftColumnWidth =
    layout.appRailWidth + (layout.showSidebar && layout.sidebarOpen ? layout.sidebarWidth : 0)
  const viewportWidth = typeof window !== 'undefined' ? window.innerWidth : null
  const reservedWidth = activityBarWidth + leftColumnWidth
  const maxWidth = computeMaxRightSidebarPanelWidth(viewportWidth, reservedWidth)
  const panelWidth = clampRightSidebarPanelWidth(savedWidth, viewportWidth, reservedWidth)
  const resizeHandleRef = useRef<HTMLDivElement | null>(null)
  const announceDraftWidth = useWidthReadout(resizeHandleRef)
  const { containerRef, isResizing, onResizeStart } = useSidebarResize<HTMLDivElement>({
    isOpen: true,
    width: panelWidth,
    minWidth: RIGHT_SIDEBAR_MIN_WIDTH,
    maxWidth,
    deltaSign: -1,
    renderedExtraWidth: activityBarWidth,
    setWidth: setRightSidebarWidth,
    onDraftWidthChange: announceDraftWidth,
    onResizeEnd: () => onResizingChange?.(false)
  })
  useEffect(() => () => onResizingChange?.(false), [onResizingChange])
  const tabTitle = panel
    ? (items.visibleItems.find((item) => item.id === panel)?.title ??
      getRightSidebarTabLabel(panel, t))
    : ''

  const closeButton = (
    <button
      type="button"
      className="sidebar-toggle mr-1"
      onClick={toggleRightSidebar}
      {...keepPaneFocusPressProps}
      aria-label={t('auto.components.right.sidebar.index.e8e2e4ce74', 'Toggle right sidebar')}
    >
      <SidebarToggleIcon side="right" size={16} />
    </button>
  )

  return (
    <div
      ref={containerRef}
      data-right-sidebar-open=""
      className="relative flex-shrink-0 flex flex-row overflow-visible"
    >
      <div
        data-right-sidebar-panel-column=""
        className="flex flex-col flex-1 min-w-0 bg-app-canvas overflow-hidden"
      >
        <div
          className={cn(
            'flex h-(--app-header-height) min-h-(--app-header-height) items-center justify-between border-b border-sidebar-border pl-3 right-sidebar-header-drag',
            activityBarPosition === 'top'
              ? 'right-sidebar-header-inset'
              : 'right-sidebar-header-side-inset'
          )}
        >
          <span className="min-w-0 truncate text-2xs font-semibold uppercase tracking-wider text-foreground">
            {tabTitle}
          </span>
          <div className="flex shrink-0 items-center pr-1 right-sidebar-header-no-drag">
            {closeButton}
          </div>
        </div>
        <RightSidebarPanelCard activityBarPosition={activityBarPosition}>
          {onRetry ? (
            <div
              role="alert"
              className="flex flex-1 flex-col items-center justify-center gap-2 px-4 text-center"
            >
              <p className="text-xs text-muted-foreground">
                {t('auto.App.ed6b168d00', 'The right sidebar hit an error.')}
              </p>
              <Button type="button" size="sm" variant="outline" onClick={onRetry}>
                {t('common.retry', 'Retry')}
              </Button>
            </div>
          ) : panel ? (
            <RightSidebarPanelLoadingState tab={panel} title={tabTitle} />
          ) : (
            <div className="flex flex-1 items-center justify-center px-4 text-center text-2xs text-muted-foreground">
              {t(
                'auto.components.right.sidebar.index.creatingWorkspace',
                'Available when the workspace is ready'
              )}
            </div>
          )}
        </RightSidebarPanelCard>
      </div>
      <RightSidebarResizeHandle
        handleRef={resizeHandleRef}
        isResizing={isResizing}
        width={panelWidth}
        maxWidth={maxWidth}
        onResizeStart={(event) => {
          onResizingChange?.(true)
          onResizeStart(event)
        }}
        onWidthChange={setRightSidebarWidth}
      />
      {activityBarPosition === 'side' ? (
        <div className="flex flex-col items-center w-10 min-w-[40px] bg-app-canvas side-activity-bar-windows-inset" />
      ) : null}
      {/* Keeps the bot's reads and published Needs you count going while the sidebar chunk loads. */}
      {bot ? <LazyBotNowProbe bot={bot} /> : null}
    </div>
  )
}

// Keep the drag handle mounted through retries until both the load and the gesture finish.
export function RightSidebarLazyHost({
  layout,
  children
}: {
  layout: Pick<
    AppChromeLayout,
    'appRailWidth' | 'showSidebar' | 'sidebarOpen' | 'sidebarWidth' | 'rightSidebarOpen'
  >
  children: React.ReactNode
}): React.JSX.Element | null {
  const [status, setStatus] = useState<'loading' | 'ready' | 'failed'>(() =>
    RightSidebar.isLoaded?.() === false ? 'loading' : 'ready'
  )
  const [isFallbackResizing, setIsFallbackResizing] = useState(false)

  useLayoutEffect(() => {
    if (status !== 'loading' || !layout.rightSidebarOpen) {
      return
    }
    let active = true
    void RightSidebar.load(() => active).then(
      () => {
        if (active) {
          setStatus('ready')
        }
      },
      () => {
        if (active) {
          setStatus('failed')
        }
      }
    )
    return () => {
      active = false
    }
  }, [layout.rightSidebarOpen, status])

  if (status !== 'ready' || isFallbackResizing) {
    return layout.rightSidebarOpen ? (
      <RightSidebarLoadingFallback
        layout={layout}
        onResizingChange={setIsFallbackResizing}
        onRetry={status === 'failed' ? () => setStatus('loading') : undefined}
      />
    ) : null
  }

  return (
    <Suspense
      fallback={layout.rightSidebarOpen ? <RightSidebarLoadingFallback layout={layout} /> : null}
    >
      {children}
    </Suspense>
  )
}

// Requests arrive through each dialog's own subscription, independently of page layout.
export const BotDialogMounts = memo(function BotDialogMounts(): React.JSX.Element {
  return (
    <>
      <BotShareReceiveMount />
      <BotTemplatesMount />
      <HandToBotMount />
      <SendTaskToBotMount />
      <SlackSetupMount />
      <DiscordSetupMount />
      <TeamsSetupMount />
      <AccountLinkMount />
      <TelegramSetupMount />
      <PluginSetupMount />
      <GitHubInstallMountGate />
    </>
  )
})

function GitHubInstallMountGate(): React.JSX.Element | null {
  return useGitHubInstallMountWanted() ? (
    <Suspense fallback={null}>
      <GitHubInstallMount />
    </Suspense>
  ) : null
}
