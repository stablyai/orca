import { memo, useContext, useState } from 'react'
import { View, Text, Pressable } from 'react-native'
import { AlertTriangle, X } from 'lucide-react-native'
import { SessionDockColumn } from './SessionDockColumn'
import { SidebarPageDragContext } from './tabs/sidebar-page-drag'
import { useSidebarContentSwipe } from './tabs/use-sidebar-content-swipe'
import { dismissMobileSessionCreateWarningState } from './tabs/mobile-session-create-warning-state'
import { pressedStyle } from '../theme/mobile-theme'
import { useMobileColors } from '../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../i18n/use-mobile-translation'
import { stylesSheet } from './mobile-session-styles'
import type { MobileSessionController } from './use-mobile-session-controller'
import { MobileSessionActiveContent } from './MobileSessionActiveContent'
import { MobileSessionCommandDock } from './MobileSessionCommandDock'
import { MobileSessionConnectionBanner } from './MobileSessionConnectionBanner'
import {
  sideStripMargin,
  sideStripPadding,
  SideStripReservedByRowProvider,
  useSessionSideStripInset
} from './session-side-strip-inset'
import { MobileDictationLiveContext } from '../dictation/mobile-dictation-live-context'
import { useMobileDictationLive } from '../dictation/use-mobile-dictation-live'
import { useThemedStyles } from '../theme/themed-styles'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import { ComposerUsageSheetHost } from '../composer-usage/ComposerUsageSheetHost'
import {
  ComposerUsageClientContext,
  ComposerUsageTabAgentContext
} from '../composer-usage/composer-usage-client-context'
import { getMobileTerminalTabHostAgentIdentity } from './tabs/mobile-terminal-tab-agent'
import { MobileSessionDockOverlapContext } from './mobile-session-dock-overlap'

// Memoized so sidebar shown/open transitions never re-render the live chat or terminal subtree.
export const MobileSessionContentRow = memo(function MobileSessionContentRow({
  controller,
  connectionIssue
}: {
  controller: MobileSessionController
  connectionIssue: boolean
}) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const {
    hostId,
    worktreeId,
    worktreeName,
    activePanel,
    setActivePanel,
    sessionContentRowWidth,
    canDockPanel,
    setCreateWarningState,
    createWarning,
    dictation,
    cancelDictation,
    handleSessionContentRowLayout,
    client,
    connState
  } = controller
  const tabAgent =
    (controller.activeSessionTab &&
      getMobileTerminalTabHostAgentIdentity(controller.activeSessionTab, controller.terminals)) ??
    null
  const strip = useSessionSideStripInset(canDockPanel && activePanel !== null)
  const dictationLive = useMobileDictationLive(dictation, cancelDictation, hostId)
  // The phone dock's open keys cover the terminal's bottom; its output lifts by that much.
  const [dockOverlap, setDockOverlap] = useState(0)
  const [terminalHeight, setTerminalHeight] = useState(0)
  // A leftward swipe across a chat, a note or a terminal opens the tabs sidebar (a terminal decides
  // its own touches and hands the swipe over). A browser tab's page and diffs take their own swipes.
  const swipeOpensSidebar = useSidebarContentSwipe(
    useContext(SidebarPageDragContext),
    controller.showNativeChat ||
      controller.activeMarkdownTab != null ||
      controller.activeSessionTab?.type === 'terminal'
  )
  return (
    <SideStripReservedByRowProvider value={strip.row !== null}>
      <View
        style={[styles.sessionContentRow, sideStripPadding(strip.row)]}
        onLayout={handleSessionContentRowLayout}
      >
        <View ref={swipeOpensSidebar} style={styles.sessionContentMain}>
          {createWarning.setupUpdate ? (
            <View style={[styles.createWarningNotice, sideStripMargin(strip.main)]}>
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
            <View style={[styles.createWarningBanner, sideStripMargin(strip.main)]}>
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
          <MobileDictationLiveContext.Provider value={dictationLive}>
            <ComposerUsageClientContext.Provider value={connState === 'connected' ? client : null}>
              <ComposerUsageTabAgentContext.Provider value={tabAgent}>
                <ComposerUsageSheetHost>
                  <MobileSessionDockOverlapContext.Provider value={dockOverlap}>
                    <MobileSessionActiveContent
                      controller={controller}
                      onTerminalHeightChange={setTerminalHeight}
                    />
                  </MobileSessionDockOverlapContext.Provider>
                  {/* Why: translate instead of resize so keyboard toggles don't trigger a server-side PTY viewport change. */}
                  <View style={sideStripMargin(strip.main)}>
                    <MobileSessionCommandDock
                      controller={controller}
                      terminalHeight={terminalHeight}
                      onOverlapChange={setDockOverlap}
                    />
                  </View>
                </ComposerUsageSheetHost>
              </ComposerUsageTabAgentContext.Provider>
            </ComposerUsageClientContext.Provider>
          </MobileDictationLiveContext.Provider>
        </View>
        {canDockPanel && activePanel !== null && (
          <SessionDockColumn
            activePanel={activePanel}
            hostId={hostId}
            worktreeId={worktreeId}
            name={worktreeName || ''}
            itemsOpen={controller.botPanel}
            itemsSlot={controller.botItemsPageSlot}
            availableWidth={sessionContentRowWidth}
            onRequestClose={() => setActivePanel(null)}
          />
        )}
        <MobileSessionConnectionBanner controller={controller} connectionIssue={connectionIssue} />
      </View>
    </SideStripReservedByRowProvider>
  )
})

function CreateWarningDismiss(props: { label: string; onPress: () => void }) {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  return (
    <Pressable
      style={({ pressed }) => [styles.createWarningDismiss, pressed && pressedStyle]}
      onPress={props.onPress}
      accessibilityLabel={props.label}
      hitSlop={8}
    >
      <X size={16} color={colors.textMuted} strokeWidth={2.2} />
    </Pressable>
  )
}
