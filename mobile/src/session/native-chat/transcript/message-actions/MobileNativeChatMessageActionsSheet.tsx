import {
  useContext,
  useRef,
  useState,
  useSyncExternalStore,
  type Dispatch,
  type RefObject,
  type SetStateAction
} from 'react'
import {
  Alert,
  Pressable,
  ScrollView,
  StyleSheet,
  Text,
  View,
  type TextInstance
} from 'react-native'
import {
  Copy,
  GitFork,
  MessageSquarePlus,
  Pencil,
  Quote,
  TextSelect,
  Trash2,
  X
} from 'lucide-react-native'
import type { NativeChatMessage } from '../../../../../../src/shared/native-chat/native-chat-types'
import { KEEP_SELECTION_PROPS } from '../../composer/quotes/MobileNativeChatQuoteTab'
import {
  useMobileNativeChatInitialTextSelection,
  useMobileNativeChatSelectedTextIn
} from '../../composer/quotes/use-mobile-native-chat-selection-quote'
import {
  applyMobileNativeChatQuoteToDraft,
  isMobileNativeChatQuotableMessage,
  isOwnUserMessage as isOwnUserChatMessage,
  resolveInitialParagraphSelection,
  type MobileNativeChatQuoteTarget,
  type TextSelectionRange
} from './mobile-native-chat-message-quote'
import {
  ActionSheetContent,
  type ActionSheetAction
} from '../../../../components/sheets/ActionSheetModal'
import { paddedIconButton } from '../../../../components/code-presentation/MobileSourceCopyButton'
import { BottomDrawer } from '../../../../components/bottom-drawer/BottomDrawer'
import { useClipboardWriter } from '../../../../platform/clipboard/clipboard'
import { triggerError } from '../../../../platform/haptics/haptics'
import { useWindowSafeAreaInsets } from '../../../../layout/side-safe-area'
import { spacing, typography, pressedStyle } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { RouteModal } from '../../../../navigation/route-modal'
import { useBackClaim } from '../../../../navigation/use-back-claim'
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
import { subscribeToNothing } from '../../../../../../src/shared/collections/subscribe-to-nothing'

type Props = {
  message: NativeChatMessage
  rewindable?: true
  quoteTarget?: MobileNativeChatQuoteTarget
  rewindUnavailableMessage?: string
  editDraft?: Dispatch<SetStateAction<string>>
  onClose: () => void
}

export function MobileNativeChatMessageActionsSheet({
  message,
  rewindable,
  quoteTarget,
  rewindUnavailableMessage,
  editDraft,
  onClose
}: Props): React.JSX.Element {
  const t = useMobileTranslation()
  const clipboard = useClipboardWriter()
  const [sheetVisible, setSheetVisible] = useState(true)
  const [selecting, setSelecting] = useState(false)
  // Wait for the drawer to unmount before presenting another native modal.
  const afterCloseAction = useRef<'select' | 'rewind' | null>(null)
  // Streaming updates must not reset an active native text selection.
  const [text] = useState(() =>
    mobileNativeChatDisplayCopyText(message, t('bots.chat.nothingToReport', 'Nothing to report'))
  )
  const closeSheet = () => setSheetVisible(false)
  const mirror = useMobileSlackMirrorContext()
  const posted = mirror?.link.mirrorPosts?.[message.id]?.state === 'posted'
  const fork = useContext(MobileNativeChatForkContext)
  const rewind = useContext(MobileNativeChatRewindContext)
  const { openRewind } = useContext(MobileNativeChatRowOverlaysContext)
  const isOwnUserMessage = isOwnUserChatMessage(message)
  // Whether Fork is listed is read once, so rows never move under the finger; its enabled state stays live.
  const [forkListed] = useState(() => {
    const offer = fork?.offerFor(message)
    return offer === 'available' || offer === 'disabled'
  })
  const forkOffer = useSyncExternalStore(
    fork?.subscribe ?? subscribeToNothing,
    () => fork?.offerFor(message) ?? 'hidden'
  )
  const newChatOffer = useSyncExternalStore(
    fork && isOwnUserMessage ? fork.subscribe : subscribeToNothing,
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
  // Both agent replies and your own messages are quotable when the composer is shown and editable.
  const quote =
    editDraft && isMobileNativeChatQuotableMessage(message)
      ? (passage: string) => editDraft((draft) => applyMobileNativeChatQuoteToDraft(draft, passage))
      : undefined
  // Like Fork: listed or not for as long as the sheet is open, while its enabled state stays live.
  const [quoteListed] = useState(quote !== undefined)
  // Frozen at open so Select text starts on the pressed paragraph of your own message and never resets while widening.
  const [initialSelection] = useState<TextSelectionRange | null>(() =>
    isOwnUserMessage ? resolveInitialParagraphSelection(text, quoteTarget) : null
  )
  const editLabel = t('common.edit', 'Edit')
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
    label: editLabel,
    icon: Pencil,
    disabled: rewindDisabledReason !== null,
    hint: rewindDisabledReason ?? undefined,
    hintLines: 4,
    accessibilityLabel: rewindDisabledReason ? `${editLabel}, ${rewindDisabledReason}` : undefined,
    onPress: () => void (afterCloseAction.current = 'rewind')
  }
  const copyAction: ActionSheetAction = {
    id: 'copyMessage',
    label: t('chat.messageActionsSheet.copyMessage', 'Copy message'),
    icon: Copy,
    disabled: text.length === 0,
    onPress: () => copyText(text)
  }
  const selectTextAction: ActionSheetAction = {
    id: 'selectText',
    label: t('chat.messageActionsSheet.selectText', 'Select text'),
    icon: TextSelect,
    disabled: text.length === 0,
    onPress: () => {
      afterCloseAction.current = 'select'
    }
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
  // Only your own messages are mirrored to Slack, so only their sheet can take one back.
  const deleteFromSlackAction: ActionSheetAction | null =
    mirror && posted
      ? {
          id: 'deleteFromSlack',
          label: t('components.native-chat.slackMirror.delete', 'Delete from Slack'),
          icon: Trash2,
          destructive: true,
          onPress: () => void mirror.post(message.id, 'delete')
        }
      : null
  const quoteAction: ActionSheetAction | null = quoteListed
    ? {
        id: 'quote',
        label: t('chat.selectionQuote.action', 'Quote'),
        icon: Quote,
        disabled: !quote || text.trim().length === 0,
        onPress: () => quote?.(text)
      }
    : null
  // Your own message: Copy, Edit (rewind to it and resend) where the chat can rewind to it, else Copy & start
  // new chat where offered, Quote where the composer is editable, and Select text; Delete from Slack once mirrored.
  const ownMessageActions: ActionSheetAction[] = [
    { ...copyAction, label: t('common.copy', 'Copy') },
    ...(showEditAndResend ? [editAction] : []),
    ...(fallbackAction ? [fallbackAction] : []),
    ...(quoteAction ? [quoteAction] : []),
    selectTextAction,
    ...(deleteFromSlackAction ? [deleteFromSlackAction] : [])
  ]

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
          actions={
            isOwnUserMessage
              ? ownMessageActions
              : [
                  copyAction,
                  ...(quoteAction ? [quoteAction] : []),
                  selectTextAction,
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
                    : [])
                ]
          }
        />
      </BottomDrawer>
      {selecting ? (
        <SelectTextScreen
          text={text}
          initialSelection={initialSelection}
          onQuote={quote}
          onClose={onClose}
        />
      ) : null}
    </>
  )
}

function SelectTextScreen({
  text,
  initialSelection,
  onQuote,
  onClose
}: {
  text: string
  initialSelection: TextSelectionRange | null
  onQuote?: (quote: string) => void
  onClose: () => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const bodyRef = useRef<TextInstance | null>(null)
  const insets = useWindowSafeAreaInsets()
  useMobileNativeChatInitialTextSelection(bodyRef, initialSelection)
  // In the web shell, system Back reaches the shell's claim stack, not this Modal: without a claim it closes the chat underneath.
  useBackClaim(() => {
    onClose()
    return true
  })
  return (
    <RouteModal visible animationType="slide" onRequestClose={onClose}>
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
          <Text style={styles.title} numberOfLines={1}>
            {t('chat.messageActionsSheet.selectText', 'Select text')}
          </Text>
          <View style={styles.headerActions}>
            {onQuote ? (
              <SelectedTextQuoteButton
                bodyRef={bodyRef}
                onQuote={(passage) => {
                  onQuote(passage)
                  onClose()
                }}
              />
            ) : null}
            <Pressable
              onPress={onClose}
              accessibilityLabel={t('common.close', 'Close')}
              accessibilityRole="button"
              style={({ pressed }) => [paddedIconButton, pressed && pressedStyle]}
            >
              <X size={20} color={colors.textSecondary} />
            </Pressable>
          </View>
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          <Text ref={bodyRef} selectable style={styles.text}>
            {text}
          </Text>
        </ScrollView>
      </View>
    </RouteModal>
  )
}

/** Its own component, so a dragged selection handle redraws only this button. */
function SelectedTextQuoteButton({
  bodyRef,
  onQuote
}: {
  bodyRef: RefObject<TextInstance | null>
  onQuote: (passage: string) => void
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const passage = useMobileNativeChatSelectedTextIn(bodyRef)
  if (passage === null) {
    return null
  }
  const label = t('chat.selectionQuote.action', 'Quote')
  return (
    <Pressable
      onPress={() => onQuote(passage)}
      {...KEEP_SELECTION_PROPS}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityHint={t(
        'chat.selectionQuote.hint',
        'Adds the selected text to your message as a quote'
      )}
      style={({ pressed }) => [styles.quote, pressed && pressedStyle]}
    >
      <Quote size={16} color={colors.textSecondary} strokeWidth={2} />
      <Text style={styles.quoteLabel}>{label}</Text>
    </Pressable>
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
  title: {
    flexShrink: 1,
    color: colors.textPrimary,
    fontSize: typography.titleSize,
    fontWeight: '600'
  },
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.sm },
  // Laid out as tall as the close button, with its 44 pt target.
  quote: {
    height: paddedIconButton.height,
    marginVertical: paddedIconButton.margin,
    paddingHorizontal: spacing.sm,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs
  },
  quoteLabel: { color: colors.textSecondary, fontSize: typography.bodySize, fontWeight: '600' },
  body: { padding: spacing.lg },
  text: { color: colors.textPrimary, fontSize: typography.bodySize, lineHeight: 22 }
}))
