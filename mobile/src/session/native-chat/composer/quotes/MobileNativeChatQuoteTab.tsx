import { useContext, useEffect, type RefObject } from 'react'
import { Alert, Pressable, Text, View, type TextInputInstance } from 'react-native'
import { Ellipsis } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { translate } from '../../../../i18n/mobile-i18n'
import { useMobileCopyFeedback } from '../../../../platform/clipboard/use-mobile-copy-feedback'
import { triggerError } from '../../../../platform/haptics/haptics'
import { radii, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { queuedMessageStylesSheet } from '../../input/queued-messages/mobile-native-chat-queued-message-styles'
import { MobileNativeChatRowOverlaysContext } from '../../transcript/message-actions/mobile-native-chat-row-overlays'
import {
  clearMobileNativeChatSelection,
  useMobileNativeChatSelectionQuote
} from './use-mobile-native-chat-selection-quote'
import {
  appendNativeChatQuote,
  formatNativeChatQuote
} from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'

// A mouse press would clear the selection, and with it the tab, before the click lands; desktop's offer does the same.
const KEEP_SELECTION_PROPS = {
  onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault()
}

/** Copy, Quote, Reply and ⋯ (the reply's sheet) for the selected reply passage, docked like the goal strip. */
export function MobileNativeChatQuoteTab({
  value,
  onChangeText,
  fieldRef
}: {
  /** The composer's draft, which the quote goes after as desktop's Add to chat puts it. */
  value: string
  onChangeText: (text: string) => void
  fieldRef: RefObject<TextInputInstance | null>
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const queuedMessageStyles = useThemedStyles(queuedMessageStylesSheet)
  const styles = useThemedStyles(quoteTabStylesSheet)
  const t = useMobileTranslation()
  const { copyText, copiedText, copiedLabel, copyAnnouncement } = useMobileCopyFeedback()
  const { replyActions } = useContext(MobileNativeChatRowOverlaysContext)
  // Mounted even with nothing selected, so replies know a long press can leave their sheet to this tab.
  useEffect(() => replyActions?.offerTab(), [replyActions])
  const quote = useMobileNativeChatSelectionQuote()
  if (quote === null) {
    return null
  }
  const replyId = quote.replyId
  const appendQuote = () =>
    onChangeText(appendNativeChatQuote(value, formatNativeChatQuote(quote.text)))
  const actions: { id: string; label: string; hint: string; onPress: () => void }[] = [
    {
      id: 'copy',
      label: copiedText === quote.text ? copiedLabel : t('common.copy', 'Copy'),
      hint: t('chat.selectionQuote.copyHint', 'Copies the selected text'),
      onPress: () =>
        void copyText(quote.text, () => {
          triggerError()
          Alert.alert(
            translate('chat.messageActionsSheet.copyFailed', 'Copy failed'),
            translate(
              'chat.messageActionsSheet.clipboardRejected',
              'The clipboard rejected the text.'
            )
          )
        })
    },
    {
      id: 'quote',
      label: t('chat.selectionQuote.action', 'Quote'),
      hint: t('chat.selectionQuote.hint', 'Adds the selected text to your message as a quote'),
      // The keyboard stays closed, so another passage of the reply can be quoted next.
      onPress: () => {
        appendQuote()
        clearMobileNativeChatSelection()
      }
    },
    {
      id: 'reply',
      label: t('chat.selectionQuote.reply', 'Reply'),
      hint: t(
        'chat.selectionQuote.replyHint',
        'Quotes the selected text in your message and opens the keyboard'
      ),
      onPress: () => {
        appendQuote()
        // A second tap must not quote it again while the focus moves.
        clearMobileNativeChatSelection()
        // In the tap itself: iOS opens the keyboard only for a focus the gesture made.
        fieldRef.current?.focus()
      }
    }
  ]
  return (
    <View
      style={[queuedMessageStyles.box, queuedMessageStyles.composerTab]}
      testID="selection-quote-tab"
      {...KEEP_SELECTION_PROPS}
    >
      <View style={styles.line}>
        <Text style={styles.text} numberOfLines={1} ellipsizeMode="tail">
          {quote.text.replace(/\s+/g, ' ')}
        </Text>
        {actions.map((action) => (
          <Pressable
            key={action.id}
            testID={`selection-quote-${action.id}`}
            accessibilityRole="button"
            accessibilityLabel={action.label}
            accessibilityHint={action.hint}
            style={({ pressed }) => [styles.action, pressed && styles.pressed]}
            onPress={action.onPress}
          >
            <View style={queuedMessageStyles.steerPill}>
              <Text style={queuedMessageStyles.steerLabel}>{action.label}</Text>
            </View>
          </Pressable>
        ))}
        {replyId !== null && replyActions?.has(replyId) ? (
          // Copy message and Fork, which a long press on the reply no longer opens.
          <Pressable
            testID="selection-quote-more"
            accessibilityRole="button"
            accessibilityLabel={t('chat.message.moreActions', 'More actions')}
            style={({ pressed }) => [queuedMessageStyles.moreButton, pressed && styles.pressed]}
            onPress={() => {
              if (replyActions.open(replyId)) {
                clearMobileNativeChatSelection()
              }
            }}
          >
            <Ellipsis size={18} color={colors.textMuted} />
          </Pressable>
        ) : null}
      </View>
      {copyAnnouncement}
    </View>
  )
}

/** Also the hidden-characters tab's, whose line wraps. */
export const quoteTabStylesSheet = themedStyleSheet((colors) => ({
  line: {
    minHeight: 44,
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    paddingLeft: spacing.md,
    paddingRight: spacing.xs,
    paddingVertical: spacing.xs
  },
  text: {
    flex: 1,
    minWidth: 0,
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  action: {
    minHeight: 44,
    justifyContent: 'center',
    borderRadius: radii.pill
  },
  pressed: {
    backgroundColor: colors.translucentFill
  }
}))
