import { useEffect, useId, useState } from 'react'
import { Modal, Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { Quote, X } from 'lucide-react-native'
import { nativeChatSelectionText } from '../../../../../../src/shared/native-chat/input/quotes/native-chat-quote-selection'
import { MobileMarkdown } from '../../../../components/markdown/MobileMarkdown'
import { MarkdownLinkHandlerContext } from '../../../../components/markdown/links/markdown-link-handler'
import { useWindowSafeAreaInsets } from '../../../../layout/side-safe-area'
import { spacing, typography, pressedStyle } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'

const ignoreLink = () => {}

export function MobileNativeChatSelectTextScreen({
  text,
  agentReply,
  onClose,
  onQuote
}: {
  text: string
  agentReply: boolean
  onClose: () => void
  onQuote?: (selection: string) => void
}): React.JSX.Element {
  const colors = useMobileColors()
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  const insets = useWindowSafeAreaInsets()
  const proseId = useId()
  const renderProse = agentReply && Platform.OS === 'web'
  const offerQuote = renderProse && onQuote !== undefined
  const [quote, setQuote] = useState('')
  useEffect(() => {
    if (!offerQuote) {
      return
    }
    const update = () => {
      const root = document.getElementById(proseId)
      const selection = document.getSelection()
      const range = selection?.rangeCount === 1 ? selection.getRangeAt(0) : null
      setQuote(
        root &&
          selection &&
          range &&
          !range.collapsed &&
          root.contains(range.commonAncestorContainer)
          ? nativeChatSelectionText(selection, root).trim()
          : ''
      )
    }
    document.addEventListener('selectionchange', update)
    return () => document.removeEventListener('selectionchange', update)
  }, [proseId, offerQuote])
  const quoteLabel = t('chat.selectionQuote.action', 'Quote')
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
          <View style={styles.headerActions}>
            {offerQuote ? (
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={quoteLabel}
                disabled={!quote}
                {...{ onMouseDown: (event: { preventDefault(): void }) => event.preventDefault() }}
                style={({ pressed }) => [
                  styles.quote,
                  !quote && styles.disabled,
                  pressed && pressedStyle
                ]}
                onPress={() => {
                  if (quote) {
                    onQuote?.(quote)
                    onClose()
                  }
                }}
              >
                <Quote size={16} color={colors.textPrimary} />
                <Text style={styles.quoteLabel}>{quoteLabel}</Text>
              </Pressable>
            ) : null}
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
        </View>
        <ScrollView contentContainerStyle={styles.body}>
          {renderProse ? (
            <View nativeID={proseId}>
              <MarkdownLinkHandlerContext.Provider value={ignoreLink}>
                <MobileMarkdown content={text} rangeSelectable chatMath ramp="chat" />
              </MarkdownLinkHandlerContext.Provider>
            </View>
          ) : (
            <Text selectable style={styles.text}>
              {text}
            </Text>
          )}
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
  headerActions: { flexDirection: 'row', alignItems: 'center', gap: spacing.md },
  quote: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.xs,
    padding: spacing.xs
  },
  quoteLabel: { color: colors.textPrimary, fontSize: typography.bodySize },
  disabled: { opacity: 0.45 },
  close: { padding: spacing.xs },
  body: { padding: spacing.lg },
  text: { color: colors.textPrimary, fontSize: typography.bodySize, lineHeight: 22 }
}))
