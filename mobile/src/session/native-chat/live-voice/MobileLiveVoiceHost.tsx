import {
  createContext,
  useContext,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
  type ReactNode
} from 'react'
import { StyleSheet, Text, View } from 'react-native'
import { MobilePendingButton } from '../../../components/controls/MobilePendingButton'
import { useMobileTranslation } from '../../../i18n/use-mobile-translation'
import { useRouteShown } from '../../../navigation/route-shown'
import { radii, spacing, type } from '../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../theme/themed-styles'
import { useMobileColors } from '../../../theme/use-mobile-color-scheme'
import type { MobileSessionController } from '../../use-mobile-session-controller'
import {
  leaveLiveVoice,
  liveVoiceCall,
  readLiveVoice,
  subscribeLiveVoice
} from './mobile-live-voice-store'

const OpenCallChatContext = createContext<(() => void) | null>(null)

/** Goes back to the call's chat, with the call still on; null when it is on screen. */
export function MobileOpenCallChatButton() {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const open = useContext(OpenCallChatContext)
  return open ? (
    <MobilePendingButton
      style={styles.button}
      labelStyle={styles.buttonText}
      spinnerColor={colors.textSecondary}
      label={t('chat.liveVoice.openChat', 'Open call chat')}
      onPress={open}
    />
  ) : null
}

export type MobileLiveVoiceHostController = Pick<
  MobileSessionController,
  | 'client'
  | 'sessionTabs'
  | 'activeSessionTab'
  | 'switchSessionTab'
  | 'openNativeSession'
  | 'worktreeId'
  | 'nativeChatController'
  | 'showLoadingState'
  | 'showEmptyState'
  | 'showOfflineState'
  | 'activeMarkdownTab'
  | 'activeFileTab'
  | 'activeBrowserTab'
  | 'activePendingTerminalTab'
>

/** Keeps a call through this screen's tabs, with its own row above the ones that are not chats. */
export function MobileLiveVoiceHost({
  controller,
  children
}: {
  controller: MobileLiveVoiceHostController
  children: ReactNode
}) {
  const { client, sessionTabs, activeSessionTab, switchSessionTab } = controller
  const { openNativeSession, worktreeId } = controller
  const chatShown =
    controller.nativeChatController.showNativeChat &&
    !(
      controller.showLoadingState ||
      controller.showEmptyState ||
      controller.showOfflineState ||
      controller.activeMarkdownTab ||
      controller.activeFileTab ||
      controller.activeBrowserTab ||
      controller.activePendingTerminalTab
    )
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const { state, chatSessionId } = useSyncExternalStore(subscribeLiveVoice, readLiveVoice)
  const routeShown = useRouteShown()
  useLayoutEffect(() => (routeShown ? leaveLiveVoice : undefined), [client, routeShown])
  const active = state === 'live' || state === 'pending'
  const openChat = useMemo(() => {
    if (!active || !chatSessionId) {
      return null
    }
    const tab = sessionTabs.find(
      (tab) => tab.type === 'agent-session' && tab.sessionId === chatSessionId
    )
    if (tab) {
      return tab.id === activeSessionTab?.id ? null : () => switchSessionTab(tab)
    }
    // Its tab was closed with the call still on.
    const structuredSession = { sessionId: chatSessionId, workspaceId: worktreeId }
    return () => void openNativeSession({ kind: 'history', structuredSession })
  }, [
    active,
    chatSessionId,
    sessionTabs,
    activeSessionTab?.id,
    switchSessionTab,
    openNativeSession,
    worktreeId
  ])
  return (
    <OpenCallChatContext.Provider value={openChat}>
      {active && !chatShown ? (
        <View style={styles.bar}>
          <Text accessibilityLiveRegion="polite" style={styles.status}>
            {state === 'live'
              ? t('chat.liveVoice.live', 'Microphone live')
              : t('chat.liveVoice.connecting', 'Connecting to GPT-Live 1.2…')}
          </Text>
          <MobileOpenCallChatButton />
          <MobilePendingButton
            style={styles.button}
            labelStyle={styles.buttonText}
            spinnerColor={colors.textSecondary}
            label={t('chat.liveVoice.end', 'End')}
            onPress={() => liveVoiceCall.current?.stop()}
          />
        </View>
      ) : null}
      {children}
    </OpenCallChatContext.Provider>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  bar: {
    alignSelf: 'flex-end',
    marginHorizontal: spacing.md,
    marginVertical: spacing.xs,
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: colors.chatPanel,
    borderColor: colors.composerBorder,
    borderWidth: StyleSheet.hairlineWidth,
    borderRadius: radii.surface,
    paddingHorizontal: spacing.sm
  },
  status: { ...type.chatAuthor, color: colors.chatForegroundStrong },
  button: {
    minHeight: 44,
    minWidth: 44,
    paddingHorizontal: spacing.sm,
    justifyContent: 'center',
    alignSelf: 'flex-start'
  },
  buttonText: { ...type.buttonCompact, color: colors.textSecondary }
}))
