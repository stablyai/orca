import { useOpenHostAccounts } from '../accounts/use-open-mobile-accounts'
import { useChatAccountSignIn } from '../accounts/sign-in/use-chat-account-sign-in'
import type { MobileSessionGroups } from './mobile-session-groups'
import { memo, useCallback, useContext, useEffect, useState, type RefObject } from 'react'
import { Keyboard, StyleSheet, View, Text, Pressable, type HostInstance } from 'react-native'
import { AlertTriangle, X } from 'lucide-react-native'
import { SessionDockColumn } from './SessionDockColumn'
import { SidebarPageDragContext } from './tabs/sidebar-page-drag'
import { useSidebarContentSwipe } from './tabs/use-sidebar-content-swipe'
import { dismissMobileSessionCreateWarningState } from './tabs/mobile-session-create-warning-state'
import { pressedStyle } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { stylesSheet } from './mobile-session-styles'
import type { PendingNewTab } from './tabs/pending-new-tab'
import { SessionPageStage } from './motion/SessionPageStage'
import type { SessionPageMotion } from './motion/use-session-page-motion'
import { TerminalRailScheme } from '../terminal/session/accessory-keys/TerminalRailScheme'
import { useTerminalRailGround } from '../terminal/session/accessory-keys/terminal-rail-ground'
import { MobileSessionActiveContent } from './MobileSessionActiveContent'
import {
  MobileSessionCommandDock,
  type MobileSessionCommandDockController
} from './MobileSessionCommandDock'
import {
  MobileSessionConnectionBanner,
  type MobileSessionConnectionBannerController
} from './MobileSessionConnectionBanner'
import { MobileSessionPausedBotBanner } from './MobileSessionPausedBotBanner'
import { MobileBotPausedContext, useMobilePausedBot } from './native-chat/use-mobile-paused-bot'
import { MobileDictationLiveContext } from '../dictation/mobile-dictation-live-context'
import { useMobileDictationLive } from '../dictation/use-mobile-dictation-live'
import { useThemedStyles } from '../theme/themed-styles'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import { MobileSessionColumnContext } from './mobile-session-column'
import { MobileSessionDockOverlapContext } from './mobile-session-dock-overlap'
import { useHostProfile } from '../host-catalog/use-host-profile'
import { useHostDisplay } from '../host-descriptors/use-host-display'
import { useWorkspaceExecutionHost } from '../navigation/workspace-execution-host'
import { useMobileKeptPaneAccount } from './native-chat/input/queued-messages/use-mobile-kept-chat-account'
import type { MobileSessionActiveContentController } from './mobile-session-active-content-controller'

export type MobileSessionContentRowController = Pick<
  MobileSessionGroups,
  | 'route'
  | 'workspace'
  | 'screenLayout'
  | 'creation'
  | 'presentation'
  | 'sheets'
  | 'selection'
  | 'feedback'
  | 'dictationControls'
  | 'nativeChat'
  | 'tabState'
  | 'bulkClose'
  | 'panelRoutes'
  | 'bot'
> &
  MobileSessionActiveContentController &
  MobileSessionCommandDockController &
  MobileSessionConnectionBannerController

// Memoized so sidebar shown/open transitions never re-render the live chat or terminal subtree.
export const MobileSessionContentRow = memo(function MobileSessionContentRow({
  controller,
  columnRef,
  margin,
  motion,
  connectionIssue
}: {
  controller: MobileSessionContentRowController
  columnRef: RefObject<HostInstance | null>
  /** Beside the tab, to keep a wide chat readable. */
  margin: number
  motion: SessionPageMotion
  connectionIssue: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const { hostId, worktreeId } = controller.route
  const pausedBot = useMobilePausedBot(controller)
  const terminalGround = useTerminalRailGround(controller)
  const { worktreeName } = controller.workspace
  const { activePanel, setActivePanel, sessionContentRowWidth, canDockPanel } =
    controller.screenLayout
  const { setCreateWarningState } = controller.creation
  const { createWarning } = controller.feedback
  const { pendingTab, pendingTabCovers } = controller.presentation
  const opening = pendingTabCovers ? pendingTab : null
  const { dictation, cancelDictation } = controller.dictationControls
  const { handleSessionContentRowLayout } = controller.panelRoutes
  // Read before the JSX so the docked panel re-renders for these two values, not for their whole groups.
  const { botPanel } = controller.bot
  const { botItemsPageSlot } = controller.sheets
  const dictationLive = useMobileDictationLive(dictation, cancelDictation, hostId)
  // The phone dock's open keys cover the terminal's bottom; its output lifts by that much.
  const [dockOverlap, setDockOverlap] = useState(0)
  const keptPane = useMobileKeptPaneAccount(controller)
  const hostProfile = useHostProfile(hostId)
  const hostTitle = useHostDisplay(hostProfile).title
  const executionHost = useWorkspaceExecutionHost()
  const hostName = executionHost === undefined && hostProfile ? hostTitle : null
  const openNativeChatAccounts = useOpenHostAccounts(controller.route.router, hostId)
  // Accounts open on the paired host, so a chat another server runs offers none.
  const chatAccounts = useChatAccountSignIn({
    client: controller.connection.client,
    onPairedHost: executionHost === undefined,
    hostName: hostTitle,
    onSignedIn: controller.feedback.showToast,
    openAccounts: openNativeChatAccounts
  })
  const [terminalHeight, setTerminalHeight] = useState(0)
  // A leftward swipe across a chat, a note or a terminal opens the tabs sidebar (a terminal decides
  // its own touches and hands the swipe over). A browser tab's page and diffs take their own swipes.
  const swipeOpensSidebar = useSidebarContentSwipe(
    useContext(SidebarPageDragContext),
    controller.nativeChat.showNativeChat ||
      controller.bulkClose.activeMarkdownTab != null ||
      controller.selection.activeSessionTab?.type === 'terminal'
  )
  const setColumn = useCallback(
    (node: HostInstance | null) => {
      columnRef.current = node
      swipeOpensSidebar(node)
    },
    [columnRef, swipeOpensSidebar]
  )
  return (
    <View style={styles.sessionContentRow} onLayout={handleSessionContentRowLayout}>
      <View
        ref={setColumn}
        style={[styles.sessionContentMain, margin > 0 && { paddingHorizontal: margin }]}
      >
        {createWarning.setupUpdate ? (
          <View style={styles.createWarningNotice}>
            <View style={styles.createWarningNoticeRow}>
              <HostUpdateNotice
                variant="row"
                feature={t(
                  'session.contentRow.setupNeedsNewerOrca',
                  'Setup was approved. Running it here needs a newer version.'
                )}
              />
            </View>
            <CreateWarningDismiss
              label={t('session.contentRow.dismissSetupUpdateNotice', 'Dismiss update notice')}
              onPress={() =>
                setCreateWarningState((current) =>
                  dismissMobileSessionCreateWarningState(current, 'setupUpdate')
                )
              }
            />
          </View>
        ) : null}
        {createWarning.text ? (
          <View style={styles.createWarningBanner}>
            <AlertTriangle size={16} color={colors.statusAmber} strokeWidth={2.2} />
            <Text style={styles.createWarningText}>{createWarning.text}</Text>
            <CreateWarningDismiss
              label={t(
                'session.contentRow.dismissCreationWarning',
                'Dismiss workspace creation warning'
              )}
              onPress={() =>
                setCreateWarningState((current) =>
                  dismissMobileSessionCreateWarningState(current, 'text')
                )
              }
            />
          </View>
        ) : null}
        <MobileSessionPausedBotBanner controller={controller} routeBot={pausedBot} />
        <MobileSessionColumnContext.Provider value={columnRef}>
          <MobileDictationLiveContext.Provider value={dictationLive}>
            <SessionPageStage
              motion={motion}
              tabId={opening?.key ?? controller.tabState.activeSessionTabId}
              view={!opening && controller.nativeChat.showNativeChat ? 'chat' : 'tab'}
              opening={opening !== null}
            >
              {terminalGround === null ? null : (
                // Shows round the keyboard's corners; notices above the terminal keep the app's own.
                <View
                  pointerEvents="none"
                  style={[StyleSheet.absoluteFill, { backgroundColor: terminalGround }]}
                />
              )}
              <MobileSessionDockOverlapContext.Provider value={dockOverlap}>
                <MobileBotPausedContext.Provider value={pausedBot !== null}>
                  <MobileSessionActiveContent
                    controller={controller}
                    chatAccounts={chatAccounts}
                    accountLineShown={keptPane.account !== null}
                    hostTitle={hostTitle}
                    hostName={hostName}
                    onTerminalHeightChange={setTerminalHeight}
                  />
                </MobileBotPausedContext.Provider>
              </MobileSessionDockOverlapContext.Provider>
              {/* Why: translate instead of resize so keyboard toggles don't trigger a server-side PTY viewport change. */}
              <TerminalRailScheme controller={controller}>
                <MobileSessionCommandDock
                  controller={controller}
                  keptPane={keptPane}
                  signInSaved={chatAccounts.accountSignIn?.signInSaved}
                  hostName={hostName}
                  terminalHeight={terminalHeight}
                  onOverlapChange={setDockOverlap}
                />
              </TerminalRailScheme>
              {opening ? (
                <PendingTabPage
                  tab={opening}
                  terminals={controller.terminalState.terminals}
                  ground={terminalGround}
                />
              ) : null}
            </SessionPageStage>
          </MobileDictationLiveContext.Provider>
        </MobileSessionColumnContext.Provider>
        {chatAccounts.sheet}
        <MobileSessionConnectionBanner controller={controller} connectionIssue={connectionIssue} />
      </View>
      {canDockPanel && (
        <SessionDockColumn
          activePanel={activePanel}
          hostId={hostId}
          worktreeId={worktreeId}
          name={worktreeName || ''}
          itemsOpen={botPanel}
          itemsSlot={botItemsPageSlot}
          availableWidth={sessionContentRowWidth}
          onRequestClose={() => setActivePanel(null)}
        />
      )}
    </View>
  )
})

// Keeps typing and touches from the tab under it, which is no longer the one in front.
function PendingTabPage({
  tab,
  terminals,
  ground: around
}: {
  tab: PendingNewTab
  terminals: MobileSessionContentRowController['terminalState']['terminals']
  /** What the bar and strip around it still show, until its tab opens. */
  ground: string | null
}) {
  const styles = useThemedStyles(stylesSheet)
  // Until a terminal here has told the computer's colours, the page's own ground.
  const ground = terminals[0]?.terminalTheme?.theme.background
  useEffect(() => Keyboard.dismiss(), [])
  return (
    <View
      style={[
        styles.pendingTabPage,
        tab.type === 'terminal' &&
          !tab.agentId &&
          ground !== undefined && { backgroundColor: ground },
        around !== null && { backgroundColor: around }
      ]}
      accessibilityState={{ busy: true }}
    />
  )
}

function CreateWarningDismiss(props: { label: string; onPress: () => void }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      style={({ pressed }) => [styles.createWarningDismiss, pressed && pressedStyle]}
      onPress={props.onPress}
      accessibilityRole="button"
      accessibilityLabel={props.label}
      hitSlop={8}
    >
      <X size={16} color={colors.textMuted} strokeWidth={2.2} />
    </Pressable>
  )
}
