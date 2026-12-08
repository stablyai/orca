import { useHostUpdateToast } from '../host-update-notice/HostUpdateNotice'
import {
  Columns2,
  Copy,
  FileText,
  Pencil,
  RefreshCw,
  RotateCw,
  SquareChevronRight
} from '../components/icons/app-icons'
import { AgentSessionHistoryMenuIcon } from '../agent-history/MobileAgentSessionHistoryIcon'
import type { ActionSheetAction } from '../components/sheets/ActionSheetModal'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { useMobileBrowserProfiles } from '../browser/tab-navigation/use-mobile-browser-profiles'
import { browserSessionProfileLabel } from '../../../src/shared/browser/profiles/browser-session-profile-label'
import type { MobileSessionController } from './use-mobile-session-controller'
import { getMobileNativeChatCliForkActions } from './native-chat/history/mobile-native-chat-cli-fork'
import {
  getMobileTerminalChatContinuationActions,
  resolveMobileTerminalChatContinuation
} from './native-chat/history/mobile-terminal-chat-continuation-actions'
import { continueMobileTerminalInChat } from './mobile-terminal-chat-continuation'
import { useWorkspaceOnPairedHost } from '../navigation/workspace-execution-host'
import { isTerminalPhoneDisplayMode } from '../terminal/session/pane-layout/terminal-phone-display-mode'
import { getMobileTerminalActionSheetActions } from '../terminal/session/tab-actions/mobile-terminal-action-sheet-actions'
import { useMobileAllowAutoCloseActions, workerSubjectOf } from './tabs/mobile-worker-auto-close'
import { mobileSessionHeaderMenuScopeKey } from './mobile-header-menu-target'
import { AGENT_SESSION_PHONE_RENAME_RUNTIME_CAPABILITY } from '../../../src/shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { useRouteCapability } from '../worktree/execution-hosts/use-route-capability'

export type SessionMoreMenu = {
  groups: (readonly ActionSheetAction[])[]
  /** Pins the menu to the tab open when it opened, so a tab switch can't retarget its rows. */
  onOpenChange: (open: boolean) => void
}

/** The header's one menu: this tab's actions, the workspace's, the browser profile, then Close. */
export function useSessionMoreMenu(controller: MobileSessionController): SessionMoreMenu {
  const t = useMobileTranslation()
  const hostUpdateLine = useHostUpdateToast().message
  const {
    hostId,
    worktreeId,
    isFolderWorkspaceRoute,
    isFloatingWorkspaceRoute,
    headerMoreActionsTarget,
    setHeaderMoreActionsTarget,
    showAgentSessionHistoryAction,
    openAgentSessionHistory,
    canSplitTerminals,
    terminalSplitActive,
    setShowTerminalLayout,
    activeSessionTab,
    sessionTabs,
    connState,
    createTabBusy,
    handleOpenQuickCommands
  } = controller
  const scopeKey = mobileSessionHeaderMenuScopeKey(hostId, worktreeId)
  const target = headerMoreActionsTarget?.scopeKey === scopeKey ? headerMoreActionsTarget : null
  // A pinned tab that has since closed leaves only the workspace's rows.
  const menuTab = target
    ? (sessionTabs.find((tab) => tab.id === target.tabId) ?? null)
    : (activeSessionTab ?? null)
  const onOpenChange = (open: boolean) =>
    setHeaderMoreActionsTarget(open ? { scopeKey, tabId: activeSessionTab?.id ?? null } : null)
  const workspaceOnPairedHost = useWorkspaceOnPairedHost()
  // Hosts that can't take a phone's rename leave the row out.
  const renamesChats = useRouteCapability(AGENT_SESSION_PHONE_RENAME_RUNTIME_CAPABILITY)
  const tabActionsDisabled = createTabBusy || connState !== 'connected'
  // Native menus are built before they open, so the menu's tab is asked up front.
  const workerActions = useMobileAllowAutoCloseActions(
    controller.client,
    workerSubjectOf(menuTab ?? undefined)
  )
  const wantsBrowserProfiles = menuTab?.type === 'browser' && Boolean(menuTab.browserProfileId)
  const browserProfiles = useMobileBrowserProfiles(controller.client, wantsBrowserProfiles)
  const browserProfileLabel =
    menuTab?.type === 'browser' && menuTab.browserProfileId && browserProfiles.length > 0
      ? browserSessionProfileLabel(
          browserProfiles.find((profile) => profile.id === menuTab.browserProfileId)?.label,
          menuTab.browserProfileId,
          t('session.browserProfile.default', 'Default')
        )
      : null
  // A native menu has no footer, so the profile is a section of its own that does nothing.
  const browserProfile: ActionSheetAction[] =
    browserProfileLabel !== null
      ? [
          {
            id: 'browserProfile',
            label: `${t('session.browserProfile.title', 'Profile')} · ${browserProfileLabel}`,
            disabled: true,
            onPress: () => {}
          }
        ]
      : []
  // Files, Source control and Checks live in the tabs sidebar.
  const workspace: ActionSheetAction[] = [
    ...(showAgentSessionHistoryAction
      ? [
          {
            id: 'agentHistory',
            label: t('session.headerMoreActionsSheet.agentHistory', 'Agent history'),
            hint: t(
              'session.headerMoreActionsSheet.agentHistoryHint',
              'Browse and resume agent sessions'
            ),
            icon: AgentSessionHistoryMenuIcon,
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
      : [])
  ]
  const tabRows = (): ActionSheetAction[] => {
    const tab = menuTab
    if (!tab) {
      return []
    }
    // Continue in terminal for a chat, in chat for a terminal: [] for any other tab.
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
          hostCapabilities: controller.hostCapabilities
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
                isActive: tab.terminal === controller.activeHandle
              },
              tabs: [tab],
              isTabChatView: controller.nativeChatController.isTabChatView,
              nativeChatTranscriptIsLocalReadable: controller.nativeChatTranscriptIsLocalReadable,
              onToggleChat: controller.toggleTabChatView,
              chatContinuationActions: continueIn,
              isPhoneMode: (handle) => isTerminalPhoneDisplayMode(handle, controller.terminalModes),
              onToggleDisplayMode: (handle) => void controller.toggleDisplayMode(handle),
              onRename: controller.setRenameTarget,
              onClear: (target) => void controller.handleClearTerminal(target),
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
                    controller.setRenameTarget({ sessionId: tab.sessionId, title: tab.title })
                }
              ]
            : [])
        ]
      case 'markdown':
      case 'file': {
        const doc = tab.type === 'markdown' ? controller.markdownDocs.get(tab.id) : undefined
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
                  onPress: () => void controller.copyMarkdownText(doc.localContent)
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
                    void controller.copyMarkdownText(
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
                ? controller.discardMarkdownLocalContent(tab)
                : void controller.readFileTab(tab)
          }
        ]
      }
      case 'browser':
        // Back, forward, reload, Copy link and the system browser are on the page's own bar or placeholder.
        return controller.browserHostSupport.hardReload
          ? [
              {
                id: 'hardReload',
                label: t('session.browserTabActionSheet.hardReload', 'Hard reload'),
                icon: RotateCw,
                onPress: () => void controller.handleBrowserHardReload(tab)
              }
            ]
          : []
    }
  }
  return {
    groups: [
      [...tabRows(), ...workerActions],
      workspace,
      browserProfile,
      menuTab ? controller.closeWithBulkActions(menuTab) : []
    ],
    onOpenChange
  }
}
