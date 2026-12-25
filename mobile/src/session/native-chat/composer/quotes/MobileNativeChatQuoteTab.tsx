import { useContext, type RefObject } from 'react'
import { Pressable, Text, View, type TextInputInstance } from 'react-native'
import { Ellipsis, Quote } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { pressedStyle, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { queuedMessageStylesSheet } from '../../input/queued-messages/mobile-native-chat-queued-message-styles'
import {
  chatActionIcon,
  MobileSourceCopyButton,
  paddedIconButton
} from '../../../../components/code-presentation/MobileSourceCopyButton'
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

/** Offers the agent-reply passage the user selected as a quote, to copy, or its reply's actions, on the
 *  composer's top edge like the goal strip. */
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
  const { openReplyActions } = useContext(MobileNativeChatRowOverlaysContext)
  const selected = useMobileNativeChatSelectionQuote()
  if (selected === null) {
    return null
  }
  const { text: quote, replyId } = selected
  const label = t('chat.selectionQuote.action', 'Quote')
  return (
    <View
      style={[queuedMessageStyles.box, queuedMessageStyles.composerTab, styles.row]}
      testID="selection-quote-tab"
      {...KEEP_SELECTION_PROPS}
    >
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={label}
        accessibilityHint={t(
          'chat.selectionQuote.hint',
          'Adds the selected text to your message as a quote'
        )}
        style={({ pressed }) => [styles.line, styles.offer, pressed && styles.pressed]}
        onPress={() => {
          onChangeText(appendNativeChatQuote(value, formatNativeChatQuote(quote)))
          // In the tap itself: iOS opens the keyboard only for a focus the gesture made.
          fieldRef.current?.focus()
        }}
      >
        <Quote size={14} color={colors.textMuted} strokeWidth={2} />
        <Text style={styles.text} numberOfLines={1} ellipsizeMode="tail">
          {quote.replace(/\s+/g, ' ')}
        </Text>
        <View style={queuedMessageStyles.steerPill}>
          <Text style={queuedMessageStyles.steerLabel}>{label}</Text>
        </View>
      </Pressable>
      <MobileSourceCopyButton text={quote} padded accessibilityLabel={t('common.copy', 'Copy')} />
      {replyId !== undefined && openReplyActions ? (
        <Pressable
          accessibilityRole="button"
          accessibilityLabel={t('chat.message.moreActions', 'More actions')}
          style={({ pressed }) => [paddedIconButton, pressed && pressedStyle]}
          onPress={() => {
            // The sheet acts on the whole reply, so the passage lets go.
            clearMobileNativeChatSelection()
            openReplyActions(replyId)
          }}
        >
          <Ellipsis {...chatActionIcon} color={colors.textMuted} />
        </Pressable>
      ) : null}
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
  row: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingRight: spacing.md
  },
  offer: {
    flex: 1,
    minWidth: 0
  },
  text: {
    flex: 1,
    minWidth: 0,
    color: colors.textMuted,
    fontSize: typography.metaSize
  },
  pressed: {
    backgroundColor: colors.translucentFill
  }
}))
