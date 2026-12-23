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

const OpenVoiceChatContext = createContext<(() => void) | null>(null)

/** Opens the Codex chat doing the call's work, with the call still on; null when it is on screen. */
export function MobileOpenVoiceChatButton() {
  const t = useMobileTranslation()
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const open = useContext(OpenVoiceChatContext)
  return open ? (
    <MobilePendingButton
      style={styles.button}
      labelStyle={styles.buttonText}
      spinnerColor={colors.textSecondary}
      label={t('chat.liveVoice.openChat', 'Open voice chat')}
      onPress={open}
    />
  ) : null
}

/** Keeps a call through this screen's tabs, with its own row above the ones that are not chats. */
export function MobileLiveVoiceHost({
  controller,
  children
}: {
  controller: MobileSessionController
  children: ReactNode
}) {
  const { client, sessionTabs, activeSessionTab, switchSessionTab } = controller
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
    const tab = active
      ? sessionTabs.find((tab) => tab.type === 'agent-session' && tab.sessionId === chatSessionId)
      : undefined
    return tab && tab.id !== activeSessionTab?.id ? () => switchSessionTab(tab) : null
  }, [active, sessionTabs, chatSessionId, activeSessionTab?.id, switchSessionTab])
  return (
    <OpenVoiceChatContext.Provider value={openChat}>
      {active && !chatShown ? (
        <View style={styles.bar}>
          <Text accessibilityLiveRegion="polite" style={styles.status}>
            {state === 'live'
              ? t('chat.liveVoice.live', 'Microphone live')
              : t('chat.liveVoice.connecting', 'Connecting to GPT-Live 1.2…')}
          </Text>
          <MobileOpenVoiceChatButton />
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
    </OpenVoiceChatContext.Provider>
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
