import type { RefObject } from 'react'
import { Pressable, Text, View, type TextInputInstance } from 'react-native'
import { Quote } from 'lucide-react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { queuedMessageStylesSheet } from '../../input/queued-messages/mobile-native-chat-queued-message-styles'
import { useMobileNativeChatSelectionQuote } from './use-mobile-native-chat-selection-quote'
import {
  appendNativeChatQuote,
  formatNativeChatQuote
} from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'
import {
  clearMobileNativeChatSelection,
  readSelectedMobileReplyId,
  type MobileNativeChatAnnotationSelection
} from '../annotations/mobile-native-chat-annotations'

// A mouse press would clear the selection, and with it the tab, before the click lands; desktop's offer does the same.
export const KEEP_SELECTION_PROPS = {
  onMouseDown: (event: { preventDefault: () => void }) => event.preventDefault()
}

/** Offers the agent-reply passage the user selected as a quote, on the composer's top edge like the goal strip. */
export function MobileNativeChatQuoteTab({
  value,
  onChangeText,
  fieldRef,
  onComment
}: {
  /** The composer's draft, which the quote goes after as desktop's Add to chat puts it. */
  value: string
  onChangeText: (text: string) => void
  fieldRef: RefObject<TextInputInstance | null>
  /** Opens the in-place annotation drawer for the active selection without focusing the composer. */
  onComment?: (selection: MobileNativeChatAnnotationSelection) => void
}): React.JSX.Element | null {
  const colors = useMobileColors()
  const queuedMessageStyles = useThemedStyles(queuedMessageStylesSheet)
  const styles = useThemedStyles(quoteTabStylesSheet)
  const t = useMobileTranslation()
  const quote = useMobileNativeChatSelectionQuote()
  if (quote === null) {
    return null
  }
  const quoteLabel = t('chat.selectionQuote.action', 'Quote')
  const commentLabel = t('chat.annotations.commentAction', 'Comment')
  const handleQuote = (): void => {
    onChangeText(appendNativeChatQuote(value, formatNativeChatQuote(quote)))
    // In the tap itself: iOS opens the keyboard only for a focus the gesture made.
    fieldRef.current?.focus()
  }
  const handleComment = (): void => {
    if (!onComment) {
      return
    }
    const replyId = readSelectedMobileReplyId()
    clearMobileNativeChatSelection()
    onComment({ quote, ...(replyId ? { replyId } : {}) })
  }
  return (
    <View
      style={[queuedMessageStyles.box, queuedMessageStyles.composerTab]}
      testID="selection-quote-tab"
      {...KEEP_SELECTION_PROPS}
    >
      <View style={styles.line}>
        <Quote size={14} color={colors.textMuted} strokeWidth={2} />
        <Text style={styles.text} numberOfLines={1} ellipsizeMode="tail">
          {quote.replace(/\s+/g, ' ')}
        </Text>
        <View style={styles.actions}>
          {onComment ? (
            <Pressable
              testID="selection-comment-button"
              accessibilityRole="button"
              accessibilityLabel={commentLabel}
              accessibilityHint={t(
                'chat.annotations.commentHint',
                'Adds a comment on the selected passage without leaving your place'
              )}
              style={({ pressed }) => [queuedMessageStyles.steerPill, pressed && styles.pressed]}
              onPress={handleComment}
              {...KEEP_SELECTION_PROPS}
            >
              <Text style={queuedMessageStyles.steerLabel}>{commentLabel}</Text>
            </Pressable>
          ) : null}
          <Pressable
            testID="selection-quote-button"
            accessibilityRole="button"
            accessibilityLabel={quoteLabel}
            accessibilityHint={t(
              'chat.selectionQuote.hint',
              'Adds the selected text to your message as a quote'
            )}
            style={({ pressed }) => [queuedMessageStyles.steerPill, pressed && styles.pressed]}
            onPress={handleQuote}
            {...KEEP_SELECTION_PROPS}
          >
            <Text style={queuedMessageStyles.steerLabel}>{quoteLabel}</Text>
          </Pressable>
        </View>
      </View>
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
  actions: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    flexShrink: 0
  },
  pressed: {
    backgroundColor: colors.translucentFill
  }
}))
