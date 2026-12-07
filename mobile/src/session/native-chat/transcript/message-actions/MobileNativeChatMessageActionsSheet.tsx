import { useContext, useRef, useState, useSyncExternalStore } from 'react'
import { Alert, Modal, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import {
  Copy,
  GitFork,
  MessageSquarePlus,
  Pencil,
  TextSelect,
  Trash2,
  X
} from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import {
  ActionSheetContent,
  type ActionSheetAction
} from '../../../../components/sheets/ActionSheetModal'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { useHostUpdateToast } from '../../../../host-update-notice/HostUpdateNotice'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import { triggerError } from '../../../../platform/haptics/haptics'
import { useWindowSafeAreaInsets } from '../../../../layout/side-safe-area'
import { spacing, typography, pressedStyle } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileNativeChatDisplayCopyText } from '../messages/mobile-native-chat-display-copy'
import { useMobileSlackMirrorContext } from '../../slack-mirror/use-mobile-slack-mirror'
import { MobileNativeChatForkContext } from '../../history/use-mobile-native-chat-fork'
import { sayMobileNativeChatRewindUnavailable } from '../../history/mobile-native-chat-rewind-copy'
import { useMobileMessageTime } from '../messages/use-mobile-message-time'
import {
  MobileNativeChatRewindContext,
  MobileNativeChatRewindUnavailableContext
} from './mobile-native-chat-rewind-context'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'

const NO_SUBSCRIBE = () => () => {}

type Props = {
  message: NativeChatMessage
  rewindable?: true
  onClose: () => void
}

export function MobileNativeChatMessageActionsSheet({
  message,
  rewindable,
  onClose
}: Props): React.JSX.Element {
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const hostUpdateLine = useHostUpdateToast().message
  const [sheetVisible, setSheetVisible] = useState(true)
  const [selecting, setSelecting] = useState(false)
  // Wait for the drawer to unmount before presenting another native modal (select text or rewind confirm).
  const afterCloseAction = useRef<'select' | 'rewind' | null>(null)
  // Streaming updates must not reset an active native text selection.
  const [text] = useState(() => mobileNativeChatDisplayCopyText(message))
  const closeSheet = () => setSheetVisible(false)
  const mirror = useMobileSlackMirrorContext()
  const posted = mirror?.link.mirrorPosts?.[message.id]?.state === 'posted'
  const fork = useContext(MobileNativeChatForkContext)
  const rewind = useContext(MobileNativeChatRewindContext)
  const rewindUnavailable = useContext(MobileNativeChatRewindUnavailableContext)
  const { openRewind } = useContext(MobileNativeChatRowOverlaysContext)
  const isOwnUserMessage = message.role === 'user' && !message.from
  // Whether Fork is listed is read once, so rows never move under the finger; its enabled state stays live.
  const [forkListed] = useState(() => {
    const offer = fork?.offerFor(message)
    return offer === 'available' || offer === 'disabled'
  })
  const forkOffer = useSyncExternalStore(
    fork?.subscribe ?? NO_SUBSCRIBE,
    () => fork?.offerFor(message) ?? 'hidden'
  )
  const forkPending = useSyncExternalStore(
    fork?.subscribe ?? NO_SUBSCRIBE,
    () => fork?.isPending() ?? false
  )
  const showEditAndResend = isOwnUserMessage && rewindable === true
  const rewindDisabledReason = !showEditAndResend
    ? null
    : rewind
      ? !rewind.eligibleItemIds.has(message.id)
        ? sayMobileNativeChatRewindUnavailable('unsupported', t)
        : rewind.disabledReason
      : rewindUnavailable?.kind === 'host-update'
        ? hostUpdateLine
        : sayMobileNativeChatRewindUnavailable(
            rewindUnavailable?.kind === 'notice' ? rewindUnavailable.notice : 'unsupported',
            t
          )
  // Capture fallback row visibility once on open so rows never jump under the finger.
  const [showFallbackNewChat] = useState(
    () =>
      showEditAndResend &&
      rewindDisabledReason !== null &&
      !forkListed &&
      text.length > 0 &&
      fork?.canStartNewChatWithMessage() === true
  )
  // Only this sheet names the day ("Today 10:15 AM"); transcript rows keep their short time.
  const time = useMobileMessageTime(message.timestamp != null)
  const day = message.timestamp != null ? time.dayLabel(message.timestamp) : ''
  const forkAction: ActionSheetAction | null =
    fork && forkListed
      ? {
          id: 'fork',
          label: isOwnUserMessage
            ? t('chat.messageActionsSheet.forkFromHere', 'Fork from here')
            : t('chat.message.forkFromResponse', 'Fork from this response'),
          icon: GitFork,
          disabled: forkOffer !== 'available',
          onPress: () => fork.fork(message)
        }
      : null

  return (
    <>
      <BottomDrawer
        visible={sheetVisible}
        onClose={closeSheet}
        onAfterClose={() => {
          const next = afterCloseAction.current
          afterCloseAction.current = null
          if (next === 'select') {
            setSelecting(true)
            return
          }
          onClose()
          if (next === 'rewind') {
            openRewind(message.id)
          }
        }}
        dragContentToDismiss
      >
        <ActionSheetContent
          centeredTitle
          title={t('chat.messageActionsSheet.title', 'Message')}
          {...(day && message.timestamp != null
            ? { subtitle: day, subtitleAccessibilityLabel: time.full(message.timestamp) }
            : {})}
          onClose={closeSheet}
          actions={[
            ...(showEditAndResend
              ? [
                  {
                    id: 'editAndResend',
                    label: t('chat.messageActionsSheet.editAndResend', 'Edit & resend'),
                    icon: Pencil,
                    disabled: rewindDisabledReason !== null,
                    ...(rewindDisabledReason !== null
                      ? { hint: rewindDisabledReason, hintLines: 4 }
                      : {}),
                    onPress: () => {
                      afterCloseAction.current = 'rewind'
                    }
                  }
                ]
              : []),
            ...(isOwnUserMessage && forkAction ? [forkAction] : []),
            ...(fork && showFallbackNewChat
              ? [
                  {
                    id: 'copyAndStartNewChat',
                    label: t(
                      'chat.messageActionsSheet.copyAndStartNewChat',
                      'Copy & start new chat'
                    ),
                    icon: MessageSquarePlus,
                    disabled: forkPending || !fork.canStartNewChatWithMessage(),
                    onPress: () => {
                      void clipboard.writeText(text).catch(() => {})
                      fork.startNewChatWithMessage(message)
                    }
                  }
                ]
              : []),
            {
              id: 'copyMessage',
              label: t('chat.messageActionsSheet.copyMessage', 'Copy message'),
              icon: Copy,
              disabled: text.length === 0,
              onPress: () => {
                // Copy is silent; only a failure buzzes.
                void clipboard.writeText(text).catch((error: unknown) => {
                  triggerError()
                  Alert.alert(
                    translate('chat.messageActionsSheet.copyFailed', 'Copy failed'),
                    error instanceof Error
                      ? error.message
                      : translate(
                          'chat.messageActionsSheet.clipboardRejected',
                          'The clipboard rejected the text.'
                        )
                  )
                })
              }
            },
            {
              id: 'selectText',
              label: t('chat.messageActionsSheet.selectText', 'Select text'),
              icon: TextSelect,
              disabled: text.length === 0,
              onPress: () => {
                afterCloseAction.current = 'select'
              }
            },
            ...(!isOwnUserMessage && forkAction ? [forkAction] : []),
            ...(mirror && posted
              ? [
                  {
                    id: 'deleteFromSlack',
                    label: t('components.native-chat.slackMirror.delete', 'Delete from Slack'),
                    icon: Trash2,
                    destructive: true,
                    onPress: () => void mirror.post(message.id, 'delete')
                  }
                ]
              : [])
          ]}
        />
      </BottomDrawer>
      {selecting ? <SelectTextScreen text={text} onClose={onClose} /> : null}
    </>
  )
}

function SelectTextScreen({
  text,
  onClose
}: {
  text: string
  onClose: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View
        style={[
          styles.screen,
          {
            paddingTop: insets.top,
            paddingRight: insets.right,
            paddingBottom: insets.bottom,
            paddingLeft: insets.left
          }
        ]}
      >
        <View style={styles.header}>
          <Text style={styles.title}>
            {t('chat.messageActionsSheet.selectText', 'Select text')}
          </Text>
          <Pressable
            onPress={onClose}
            hitSlop={12}
            accessibilityLabel={t('common.close', 'Close')}
            accessibilityRole="button"
            style={({ pressed }) => [styles.close, pressed && pressedStyle]}
          >
            <X size={20} color={colors.textSecondary} />
          </Pressable>
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          <Text selectable style={styles.text}>
            {text}
          </Text>
        </ScrollView>
      </View>
    </Modal>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  screen: { flex: 1, backgroundColor: colors.bgBase },
  header: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
    paddingHorizontal: spacing.lg,
    paddingVertical: spacing.md,
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: colors.borderSubtle
  },
  title: { color: colors.textPrimary, fontSize: typography.titleSize, fontWeight: '600' },
  close: { padding: spacing.xs },
  body: { padding: spacing.lg },
  text: { color: colors.textPrimary, fontSize: typography.bodySize, lineHeight: 22 }
}))
