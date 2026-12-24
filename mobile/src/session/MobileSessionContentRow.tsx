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
import {
  MobileLiveVoiceHost,
  type MobileLiveVoiceHostController
} from './native-chat/live-voice/MobileLiveVoiceHost'
import {
  MobileSessionCommandDock,
  type MobileSessionCommandDockController
} from './MobileSessionCommandDock'
import {
  MobileSessionConnectionBanner,
  type MobileSessionConnectionBannerController
} from './MobileSessionConnectionBanner'
import { MobileDictationLiveContext } from '../dictation/mobile-dictation-live-context'
import { useMobileDictationLive } from '../dictation/use-mobile-dictation-live'
import { useThemedStyles } from '../theme/themed-styles'
import { HostUpdateNotice } from '../host-update-notice/HostUpdateNotice'
import { MobileSessionDockOverlapContext } from './mobile-session-dock-overlap'
import type { MobileSessionActiveContentController } from './mobile-session-active-content-controller'

export type MobileSessionContentRowController = Pick<
  MobileSessionController,
  | 'hostId'
  | 'worktreeId'
  | 'worktreeName'
  | 'activePanel'
  | 'setActivePanel'
  | 'sessionContentRowWidth'
  | 'canDockPanel'
  | 'setCreateWarningState'
  | 'createWarning'
  | 'dictation'
  | 'cancelDictation'
  | 'handleSessionContentRowLayout'
  | 'showNativeChat'
  | 'activeMarkdownTab'
  | 'activeSessionTab'
  | 'botPanel'
  | 'botItemsPageSlot'
> &
  MobileSessionActiveContentController &
  MobileSessionCommandDockController &
  MobileSessionConnectionBannerController &
  MobileLiveVoiceHostController

// Memoized so sidebar shown/open transitions never re-render the live chat or terminal subtree.
export const MobileSessionContentRow = memo(function MobileSessionContentRow({
  controller,
  connectionIssue
}: {
  controller: MobileSessionContentRowController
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
    handleSessionContentRowLayout
  } = controller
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
    <View style={styles.sessionContentRow} onLayout={handleSessionContentRowLayout}>
      <View ref={swipeOpensSidebar} style={styles.sessionContentMain}>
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
        <MobileDictationLiveContext.Provider value={dictationLive}>
          <MobileSessionDockOverlapContext.Provider value={dockOverlap}>
            <MobileLiveVoiceHost controller={controller}>
              <MobileSessionActiveContent
                controller={controller}
                onTerminalHeightChange={setTerminalHeight}
              />
            </MobileLiveVoiceHost>
          </MobileSessionDockOverlapContext.Provider>
          {/* Why: translate instead of resize so keyboard toggles don't trigger a server-side PTY viewport change. */}
          <MobileSessionCommandDock
            controller={controller}
            terminalHeight={terminalHeight}
            onOverlapChange={setDockOverlap}
          />
        </MobileDictationLiveContext.Provider>
        <MobileSessionConnectionBanner controller={controller} connectionIssue={connectionIssue} />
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
    </View>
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
