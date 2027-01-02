import type { MobileSessionGroups } from './mobile-session-groups'
import { useEffect, useState, type RefObject } from 'react'
import { useLocalSearchParams } from 'expo-router'
import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import type { HostInstance } from 'react-native'
import {
  AppWindow,
  Columns2,
  Copy,
  FileText,
  PanelLeftOpen,
  Pencil,
  RefreshCw,
  RotateCw,
  SquareChevronRight
} from 'lucide-react-native'
import { useAgentHistoryReadAhead } from '../agent-history/use-agent-history-read-ahead'
import { MobileAgentSessionHistoryIcon } from '../agent-history/MobileAgentSessionHistoryIcon'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { PullDownMenu } from '../components/nav-bar/PullDownMenu'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileBrowserProfiles } from '../browser/tab-navigation/use-mobile-browser-profiles'
import { browserSessionProfileLabel } from '../../../src/shared/browser/profiles/browser-session-profile-label'
import { getMobileNativeChatCliForkActions } from './native-chat/history/mobile-native-chat-cli-fork'
import {
  getMobileTerminalChatContinuationActions,
  resolveMobileTerminalChatContinuation
} from './native-chat/history/mobile-terminal-chat-continuation-actions'
import {
  continueMobileTerminalInChat,
  type MobileTerminalChatContinuationScope
} from './mobile-terminal-chat-continuation'
import {
  useWorkspaceExecutionHost,
  useWorkspaceOnPairedHost
} from '../navigation/workspace-execution-host'
import { firstParam } from '../navigation/route-param-reader'
import { useNativeVerbs } from '../mobile-web-shell/bridge/native-capabilities/use-native-verbs'
import { mobileSessionWindowRoute } from './mobile-session-window'
import { isTerminalPhoneDisplayMode } from '../terminal/session/pane-layout/terminal-phone-display-mode'
import { getMobileTerminalActionSheetActions } from '../terminal/session/tab-actions/mobile-terminal-action-sheet-actions'
import { useSessionThreadActions, type SessionThreadScope } from './use-session-thread-actions'
import { useMobileWorkerKeepOpenActions, workerSubjectOf } from './tabs/mobile-worker-auto-close'
import { useMobileNativeChatTextSize } from './native-chat/preferences/use-mobile-native-chat-text-size'
import { mobileNativeChatHoldsUnsent } from './native-chat/composer/drafts/mobile-native-chat-unsent'
import type { MobileSessionTab } from './tabs/mobile-session-tabs'
import type { MobileSessionTabSummary } from './tabs/mobile-session-tab-rows'
import {
  mobileSessionTabStopPrompt,
  useMobileSessionKeepRunningOnClose,
  useMobileSessionTabStopConfirm
} from './tabs/MobileSessionTabStopConfirm'
import {
  mobileSessionHeaderMenuScopeKey,
  resolveMobileSessionHeaderMenu
} from './mobile-header-menu-target'
import { AGENT_SESSION_PHONE_RENAME_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'
import { isOwnBotHome } from '../../../src/shared/bots/chats/bot-home-of'

type Props = {
  controller: MobileSessionHeaderMoreMenuController
  tabs: readonly MobileSessionTabSummary[]
  anchorRef: RefObject<HostInstance | null>
  align?: 'end' | 'center'
  /** Opens the tabs sidebar, where the bar shows no button for it. */
  onShowTabs?: () => void
}

export type MobileSessionHeaderMoreMenuController = Pick<
  MobileSessionGroups,
  | 'route'
  | 'connection'
  | 'tabState'
  | 'terminalState'
  | 'documents'
  | 'sheets'
  | 'selection'
  | 'hostFeatures'
  | 'nativeChat'
  | 'streamDisplay'
  | 'documentReaders'
  | 'markdownActions'
  | 'terminalWebview'
  | 'terminalInput'
  | 'terminalCreate'
  | 'contentCreate'
  | 'bulkClose'
  | 'panelRoutes'
  | 'feedback'
  | 'bot'
> &
  MobileTerminalChatContinuationScope &
  SessionThreadScope

/** The header's one menu, from ⋯ or the title: this tab's actions, the workspace's, then Close. */
export function MobileSessionHeaderMoreMenu({
  controller,
  tabs,
  anchorRef,
  align,
  onShowTabs
}: Props) {
  const colors = useMobileColors()
  const t = useMobileTranslation()
  const hostUpdateLine = useHostUpdateToast().message
  const { hostId, worktreeId, isFolderWorkspaceRoute, isFloatingWorkspaceRoute } = controller.route
  const { headerMoreActionsTarget, setHeaderMoreActionsTarget, setShowTerminalLayout } =
    controller.sheets
  const {
    showAgentSessionHistoryAction,
    openAgentSessionHistory,
    createTabBusy,
    handleOpenQuickCommands
  } = controller.panelRoutes
  const { canSplitTerminals, terminalSplitActive } = controller.terminalWebview
  const { activeSessionTab } = controller.selection
  const routeParams = useLocalSearchParams<{ expectedPeerFingerprint?: string | string[] }>()
  const executionHost = useWorkspaceExecutionHost()
  const sessionWindowRoute = mobileSessionWindowRoute({
    hostId: hostId ?? '',
    worktreeId,
    name: controller.route.routeWorktreeName,
    executionHost,
    expectedPeerFingerprint: firstParam(routeParams.expectedPeerFingerprint) || undefined,
    activeTab: activeSessionTab ?? null
  })
  const nativeVerbs = useNativeVerbs()
  const openWindow = (sideBySide: boolean) => {
    const unavailable = () =>
      controller.feedback.showToast(
        t('session.headerMoreActionsSheet.openWindowUnavailable', "Couldn't open a new window")
      )
    if (sessionWindowRoute === null || !nativeVerbs.canOpenWindow) {
      unavailable()
      return
    }
    void nativeVerbs
      .openWindow(sessionWindowRoute, sideBySide)
      .then((opened) => {
        if (!opened) {
          unavailable()
        }
      })
      .catch(unavailable)
  }
  const { activeSessionTabId, sessionTabs } = controller.tabState
  const readHistoryAhead = useAgentHistoryReadAhead(
    hostId,
    controller.connection.client,
    worktreeId
  )
  const { presentedConnState } = controller.connection
  const scopeKey = mobileSessionHeaderMenuScopeKey(hostId, worktreeId)
  const menu = resolveMobileSessionHeaderMenu({
    target: headerMoreActionsTarget,
    scopeKey,
    activeSessionTabId,
    sessionTabs
  })
  const { closeActions, stopConfirm } = useHeaderClose(controller, tabs, menu.visible)
  useEffect(() => {
    if (menu.stale) {
      setHeaderMoreActionsTarget(null)
    }
  }, [menu.stale, setHeaderMoreActionsTarget])
  // Hold the last open tab across the close fade so rows stay stable while fading out.
  const [renderedTab, setRenderedTab] = useState<MobileSessionTab | null>(null)
  if (menu.visible && renderedTab !== menu.tab) {
    setRenderedTab(menu.tab)
  }
  const menuTab = menu.visible ? menu.tab : renderedTab
  const workspaceOnPairedHost = useWorkspaceOnPairedHost()
  // Hosts that can't take a phone's rename leave the row out.
  const renamesChats = useRouteCapability(AGENT_SESSION_PHONE_RENAME_RUNTIME_CAPABILITY)
  const tabActionsDisabled = createTabBusy || presentedConnState !== 'connected'
  // Asked only while the menu shows, as the sheet it replaced asked only once opened.
  const workerActions = useMobileWorkerKeepOpenActions(
    controller.connection.client,
    menu.visible ? workerSubjectOf(menu.tab ?? undefined) : null,
    controller.feedback.showToast
  )
  const textSize = useMobileNativeChatTextSize()
  const showsChat =
    menuTab?.type === 'agent-session' ||
    (menuTab?.type === 'terminal' &&
      controller.nativeChat.nativeChatController.isTabChatView(menuTab.id))
  const thread = useSessionThreadActions(controller, activeSessionTab ?? null, menu.visible)
  // Prefetch on an active browser tab so the profile footer is ready before the menu opens.
  const wantsBrowserProfiles =
    (activeSessionTab?.type === 'browser' && Boolean(activeSessionTab.browserProfileId)) ||
    (menu.visible && menuTab?.type === 'browser' && Boolean(menuTab.browserProfileId))
  const browserProfiles = useMobileBrowserProfiles(
    controller.connection.client,
    wantsBrowserProfiles
  )
  const browserProfileLabel =
    menuTab?.type === 'browser' && menuTab.browserProfileId && browserProfiles.length > 0
      ? browserSessionProfileLabel(
          browserProfiles.find((profile) => profile.id === menuTab.browserProfileId)?.label,
          menuTab.browserProfileId,
          t('session.browserProfile.default', 'Default')
        )
      : null
  const browserProfileFooter =
    browserProfileLabel !== null
      ? `${t('session.browserProfile.title', 'Profile')} · ${browserProfileLabel}`
      : null
  // Files, Source control and Checks live in the tabs sidebar.
  const workspace: ActionSheetAction[] = [
    ...(onShowTabs
      ? [
          {
            id: 'tabs',
            label: t('session.header.tabsAndFiles', 'Tabs and files'),
            icon: PanelLeftOpen,
            closeBeforePress: true,
            onPress: onShowTabs
          }
        ]
      : []),
    ...(showAgentSessionHistoryAction
      ? [
          {
            id: 'agentHistory',
            label: t('session.headerMoreActionsSheet.agentHistory', 'Agent history'),
            hint: t(
              'session.headerMoreActionsSheet.agentHistoryHint',
              'Browse and resume agent threads'
            ),
            renderIcon: () => (
              <MobileAgentSessionHistoryIcon size={17} color={colors.textPrimary} strokeWidth={2} />
            ),
            readAhead: readHistoryAhead,
            onPress: openAgentSessionHistory
          }
        ]
      : []),
    // Desktop hides quick commands where there is no repo to run them in.
    ...(!isFolderWorkspaceRoute && !isFloatingWorkspaceRoute
      ? [
          {
            id: 'quickCommands',
            label: t('session.header.quickCommands', 'Quick commands'),
            icon: SquareChevronRight,
            disabled: tabActionsDisabled,
            closeBeforePress: true,
            onPress: handleOpenQuickCommands
          }
        ]
      : []),
    ...(canSplitTerminals || terminalSplitActive
      ? [
          {
            id: 'terminalLayout',
            label: t('session.header.terminalLayout', 'Terminal layout'),
            icon: Columns2,
            closeBeforePress: true,
            onPress: () => setShowTerminalLayout(true)
          }
        ]
      : []),
    ...(nativeVerbs.canOpenWindow && sessionWindowRoute !== null
      ? [
          {
            id: 'openInNewWindow',
            label: t('session.headerMoreActionsSheet.openInNewWindow', 'Open in new window'),
            icon: AppWindow,
            closeBeforePress: true,
            onPress: () => openWindow(false)
          },
          ...(nativeVerbs.canOpenWindowSplit
            ? [
                {
                  id: 'openInSplitScreen',
                  label: t(
                    'session.headerMoreActionsSheet.openInSplitScreen',
                    'Open in split screen'
                  ),
                  icon: Columns2,
                  closeBeforePress: true,
                  onPress: () => openWindow(true)
                }
              ]
            : [])
        ]
      : [])
  ]
  const tabRows = (): ActionSheetAction[] => {
    const tab = menuTab
    if (!tab) {
      return []
    }
    // Open a copy in terminal for a chat, resume in new chat for a terminal: [] for any other tab.
    const continueIn: ActionSheetAction[] = [
      ...getMobileNativeChatCliForkActions({
        controller,
        tab: tab.type === 'agent-session' ? tab : null,
        workspaceOnPairedHost,
        t
      }).map((action) => ({ ...action, disabled: tabActionsDisabled })),
      ...getMobileTerminalChatContinuationActions({
        continuation: resolveMobileTerminalChatContinuation({
          tab,
          hostCapabilities: controller.connection.hostCapabilities
        }),
        onContinue: (continuation) =>
          void continueMobileTerminalInChat(controller, continuation, hostUpdateLine),
        t
      }).map((action) => ({ ...action, disabled: tabActionsDisabled }))
    ]
    switch (tab.type) {
      case 'terminal':
        return typeof tab.terminal === 'string'
          ? getMobileTerminalActionSheetActions({
              target: {
                handle: tab.terminal,
                title: tab.title,
                isActive: tab.terminal === controller.tabState.activeHandle
              },
              tabs: [tab],
              isTabChatView: controller.nativeChat.nativeChatController.isTabChatView,
              nativeChatTranscriptIsLocalReadable:
                controller.nativeChat.nativeChatTranscriptIsLocalReadable,
              onToggleChat: controller.nativeChat.toggleTabChatView,
              chatContinuationActions: continueIn,
              isPhoneMode: (handle) =>
                isTerminalPhoneDisplayMode(handle, controller.terminalState.terminalModes),
              onToggleDisplayMode: (handle) =>
                void controller.streamDisplay.toggleDisplayMode(handle),
              onRename: controller.sheets.setRenameTarget,
              onClear: (target) => void controller.terminalInput.handleClearTerminal(target),
              t
            })
          : []
      case 'agent-session':
        return [
          ...continueIn,
          ...(renamesChats
            ? [
                {
                  id: 'rename',
                  label: t('session.terminalActionSheetActions.rename', 'Rename'),
                  icon: Pencil,
                  closeBeforePress: true,
                  onPress: () =>
                    controller.sheets.setRenameTarget({
                      sessionId: tab.sessionId,
                      title: tab.title
                    })
                }
              ]
            : [])
        ]
      case 'markdown':
      case 'file': {
        const doc =
          tab.type === 'markdown' ? controller.documents.markdownDocs.get(tab.id) : undefined
        const path = tab.filePath || tab.relativePath
        return [
          // Copies what the phone shows, edits included, and leaves the draft in place.
          ...(doc?.status === 'ready'
            ? [
                {
                  id: 'copy',
                  label: doc.truncated
                    ? t('session.markdownReader.copyLoaded', 'Copy loaded')
                    : t('common.copy', 'Copy'),
                  icon: Copy,
                  onPress: () => void controller.markdownActions.copyMarkdownText(doc.localContent)
                }
              ]
            : []),
          ...(path
            ? [
                {
                  id: 'copyPath',
                  label: t('session.sheets.copyPath', 'Copy path'),
                  icon: FileText,
                  onPress: () =>
                    void controller.markdownActions.copyMarkdownText(
                      path,
                      t('session.useMarkdownActions.pathCopied', 'Path copied')
                    )
                }
              ]
            : []),
          {
            id: 'refresh',
            label: t('common.refresh', 'Refresh'),
            icon: RefreshCw,
            // A dirty markdown refresh asks first, in its own modal, once the menu's is gone.
            closeBeforePress: tab.type === 'markdown',
            onPress: () =>
              tab.type === 'markdown'
                ? controller.markdownActions.discardMarkdownLocalContent(tab)
                : void controller.documentReaders.readFileTab(tab, true, {
                    // Offline, a remount would trade a playable preview for an error.
                    refreshMedia: controller.connection.connState === 'connected'
                  })
          }
        ]
      }
      case 'browser':
        // Back, forward, reload, Copy link and the system browser are on the page's own bar or placeholder.
        return controller.hostFeatures.browserHostSupport.hardReload
          ? [
              {
                id: 'hardReload',
                label: t('session.browserTabActionSheet.hardReload', 'Hard reload'),
                icon: RotateCw,
                onPress: () => void controller.contentCreate.handleBrowserHardReload(tab)
              }
            ]
          : []
    }
  }
  return (
    <>
      <PullDownMenu
        visible={menu.visible}
        anchorRef={anchorRef}
        align={align}
        footer={browserProfileFooter}
        // A builder, so a closed menu scans no tabs on the header's renders.
        groups={() => [
          thread.rows,
          [...tabRows(), ...(showsChat ? [textSize.action] : []), ...workerActions],
          workspace,
          menuTab ? closeActions(menuTab) : []
        ]}
        onClose={() => setHeaderMoreActionsTarget(null)}
      />
      {thread.sheets}
      {textSize.sheet}
      {stopConfirm}
    </>
  )
}

const NO_TABS: readonly MobileSessionTabSummary[] = []

/** Close tab and Close other tabs; one whose agent would stop asks first, as the sidebar's × does. */
function useHeaderClose(
  controller: MobileSessionHeaderMoreMenuController,
  tabs: readonly MobileSessionTabSummary[],
  menuVisible: boolean
) {
  const keepsRunningOnClose = useMobileSessionKeepRunningOnClose(
    controller.connection.client,
    menuVisible ? tabs : NO_TABS
  )
  const { ask, confirm } = useMobileSessionTabStopConfirm(
    controller.closeActions.handleCloseSessionTab,
    tabs,
    controller.tabState.activeSessionTabId
  )
  const closeActions = (tab: MobileSessionTab): ActionSheetAction[] => {
    // A bot's Home stays open, as desktop's tab menu keeps it; the others still close from it.
    if (
      tab.type === 'agent-session' &&
      isOwnBotHome(controller.bot.routeBot?.bot ?? null, tab.sessionId)
    ) {
      return controller.bulkClose.bulkCloseActions(tab.id)
    }
    const stop = mobileSessionTabStopPrompt(
      tabs.filter((row) => row.tab.id === tab.id),
      keepsRunningOnClose,
      (closing) => mobileNativeChatHoldsUnsent(controller.route, closing.id)
    )
    return controller.bulkClose.closeWithBulkActions(tab, stop ? () => ask(stop) : undefined)
  }
  return { closeActions, stopConfirm: confirm }
}
