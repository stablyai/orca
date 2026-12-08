import { useContext, useRef, useState, useSyncExternalStore } from 'react'
import { Alert, Modal, StyleSheet } from 'react-native'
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
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import { triggerError } from '../../../../platform/haptics/haptics'
import { useWindowSafeAreaInsets } from '../../../../layout/side-safe-area'
import { ScrollView, View } from '../../../../ui/primitives'
import { Text } from '../../../../ui/components/Text'
import { IconButton } from '../../../../ui/components/IconButton'
import { translate } from '../../../../i18n/mobile-i18n'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { mobileNativeChatDisplayCopyText } from '../messages/mobile-native-chat-display-copy'
import { useMobileSlackMirrorContext } from '../../slack-mirror/use-mobile-slack-mirror'
import { MobileNativeChatForkContext } from '../../history/use-mobile-native-chat-fork'
import { isTransferableMobileImageBlock } from '../../composer/drafts/mobile-created-chat-draft'
import { sayMobileNativeChatRewind } from '../../history/mobile-native-chat-rewind-copy'
import { useMobileMessageTime } from '../messages/use-mobile-message-time'
import { MobileNativeChatRewindContext } from './mobile-native-chat-rewind-context'
import { MobileNativeChatRowOverlaysContext } from './mobile-native-chat-row-overlays'

const NO_SUBSCRIBE = () => () => {}

type Props = {
  message: NativeChatMessage
  rewindable?: true
  rewindUnavailableMessage?: string
  onClose: () => void
}

export function MobileNativeChatMessageActionsSheet({
  message,
  rewindable,
  rewindUnavailableMessage,
  onClose
}: Props): React.JSX.Element {
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const [sheetVisible, setSheetVisible] = useState(true)
  const [selecting, setSelecting] = useState(false)
  // Wait for the drawer to unmount before presenting another native modal.
  const afterCloseAction = useRef<'select' | 'rewind' | null>(null)
  // Streaming updates must not reset an active native text selection.
  const [text] = useState(() => mobileNativeChatDisplayCopyText(message))
  const closeSheet = () => setSheetVisible(false)
  const mirror = useMobileSlackMirrorContext()
  const posted = mirror?.link.mirrorPosts?.[message.id]?.state === 'posted'
  const fork = useContext(MobileNativeChatForkContext)
  const rewind = useContext(MobileNativeChatRewindContext)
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
  const newChatOffer = useSyncExternalStore(
    fork && isOwnUserMessage ? fork.subscribe : NO_SUBSCRIBE,
    () => (isOwnUserMessage ? (fork?.newChatOffer() ?? 'hidden') : 'hidden')
  )
  const showEditAndResend = isOwnUserMessage && rewindable === true
  const rewindDisabledReason = !showEditAndResend
    ? null
    : rewind
      ? !rewind.eligibleItemIds.has(message.id)
        ? sayMobileNativeChatRewind('unsupported', t)
        : rewind.disabledReason
      : (rewindUnavailableMessage ?? sayMobileNativeChatRewind('unsupported', t))
  // Read once at open so the fallback row never appears/disappears under the finger; disabled stays live.
  const [newChatListed] = useState(
    () =>
      isOwnUserMessage &&
      (!showEditAndResend || rewindDisabledReason !== null) &&
      newChatOffer !== 'hidden' &&
      (text.trim().length > 0 || message.blocks.some(isTransferableMobileImageBlock))
  )
  const editAndResendLabel = t('chat.messageActionsSheet.editAndResend', 'Edit & resend')
  // Only this sheet names the day ("Today 10:15 AM"); transcript rows keep their short time.
  const time = useMobileMessageTime(message.timestamp != null)
  const day = message.timestamp != null ? time.dayLabel(message.timestamp) : ''
  const copyText = (value: string) => {
    // Copy is silent; only a failure buzzes.
    void clipboard.writeText(value).catch((error: unknown) => {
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
  const editAction: ActionSheetAction = {
    id: 'editAndResend',
    label: editAndResendLabel,
    icon: Pencil,
    disabled: rewindDisabledReason !== null,
    hint: rewindDisabledReason ?? undefined,
    hintLines: 4,
    accessibilityLabel: rewindDisabledReason
      ? `${editAndResendLabel}, ${rewindDisabledReason}`
      : undefined,
    onPress: () => void (afterCloseAction.current = 'rewind')
  }
  const fallbackAction: ActionSheetAction | null =
    fork && newChatListed
      ? {
          id: 'copyAndStartNewChat',
          label: t('chat.messageActionsSheet.copyAndStartNewChat', 'Copy & start new chat'),
          icon: MessageSquarePlus,
          disabled: newChatOffer !== 'available',
          onPress: () => fork.startNewChatWithMessage(message, copyText)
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
            return setSelecting(true)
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
            ...(showEditAndResend ? [editAction] : []),
            ...(fallbackAction ? [fallbackAction] : []),
            {
              id: 'copyMessage',
              label: t('chat.messageActionsSheet.copyMessage', 'Copy message'),
              icon: Copy,
              disabled: text.length === 0,
              onPress: () => copyText(text)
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
            ...(fork && forkListed
              ? [
                  {
                    id: 'fork',
                    label: t('chat.message.forkFromResponse', 'Fork from this response'),
                    icon: GitFork,
                    disabled: forkOffer !== 'available',
                    onPress: () => fork.fork(message)
                  }
                ]
              : []),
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
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  return (
    <Modal visible animationType="slide" onRequestClose={onClose}>
      <View
        className="flex-1 bg-background"
        style={{
          paddingTop: insets.top,
          paddingRight: insets.right,
          paddingBottom: insets.bottom,
          paddingLeft: insets.left
        }}
      >
        <View
          className="flex-row items-center justify-between border-separator py-0 pr-1 pl-4"
          style={HAIRLINE_BOTTOM}
        >
          <Text variant="title">{t('chat.messageActionsSheet.selectText', 'Select text')}</Text>
          <IconButton icon={X} accessibilityLabel={t('common.close', 'Close')} onPress={onClose} />
        </View>
        <ScrollView contentContainerClassName="p-4">
          <Text selectable>{text}</Text>
        </ScrollView>
      </View>
    </Modal>
  )
}

const HAIRLINE_BOTTOM = { borderBottomWidth: StyleSheet.hairlineWidth } as const
