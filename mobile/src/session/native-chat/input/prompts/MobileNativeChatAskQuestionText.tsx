import { useMemo, useState } from 'react'
import { Pressable, Text, useWindowDimensions, View } from 'react-native'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import { useKeyboardOcclusion } from '../../../../platform/keyboard/keyboard-occlusion'
import { pressedStyle, spacing } from '../../../../theme/mobile-theme'
import { useThemedStyles } from '../../../../theme/themed-styles'
import { markdownPlainText } from '../../../../../../src/shared/markdown/markdown-plain-text'
import { MobileNativeChatQuestionText } from '../../transcript/message-content/MobileNativeChatQuestionText'
import { splitAskingSentence } from './mobile-ask-sentence'
import { mobileNativeChatAskStylesSheet } from './MobileNativeChatAsk.styles'
import { exceedsLines } from './MobileNativeChatPermissionContext'
import { PromptCardAskerLine } from './MobileNativeChatPromptCardTitle'

const CHARACTER_WIDTH = 8

/** The question: what asks stays whole and bold; a long explanation before it folds behind More. */
export function MobileNativeChatAskQuestionText({
  question,
  askId
}: {
  question: string
  /** Names the options after the sentence that asks. */
  askId: string
}): React.JSX.Element {
  const styles = useThemedStyles(mobileNativeChatAskStylesSheet)
  const t = useMobileTranslation()
  const { width, fontScale } = useWindowDimensions()
  const keyboardUp = useKeyboardOcclusion() > 0
  const [open, setOpen] = useState(false)
  const parts = useMemo(() => splitAskingSentence(question), [question])
  const lead = parts ? parts.before : question.trim()
  const lines = parts ? (keyboardUp ? 1 : 3) : keyboardUp ? 3 : 6
  const perLine = Math.floor((width - spacing.xxl * 2) / (CHARACTER_WIDTH * fontScale))
  // CJK characters are about twice as wide.
  const long = exceedsLines(lead.replace(/[\u2e80-\uffef]/g, '··'), lines, perLine)
  const hidden = open ? '' : (parts?.after ?? '')
  const toggle =
    long || parts?.after ? (
      <Pressable
        accessibilityRole="button"
        accessibilityState={{ expanded: open }}
        aria-expanded={open}
        onPress={() => setOpen(!open)}
        style={({ pressed }) => [styles.more, pressed && pressedStyle]}
      >
        <Text style={styles.moreText}>
          {open ? t('chat.permission.showLess', 'Less') : t('chat.permission.showMore', 'More')}
        </Text>
      </Pressable>
    ) : null
  return (
    <View style={styles.question}>
      <PromptCardAskerLine flush />
      {lead ? (
        <View nativeID={parts ? undefined : askId}>
          {long && !open ? (
            <Text style={styles.explanation} numberOfLines={lines}>
              {markdownPlainText(lead)}
            </Text>
          ) : (
            <MobileNativeChatQuestionText
              title
              tone={parts || long ? 'explanation' : undefined}
              content={lead}
            />
          )}
        </View>
      ) : null}
      {lead ? toggle : null}
      {parts ? (
        // While text after the ask is folded, a screen reader still hears it here.
        <View
          nativeID={askId}
          accessible={hidden !== ''}
          accessibilityLabel={hidden ? markdownPlainText(`${parts.ask} ${hidden}`) : undefined}
        >
          <MobileNativeChatQuestionText title content={parts.ask} />
        </View>
      ) : null}
      {parts?.after && open ? (
        <MobileNativeChatQuestionText title tone="explanation" content={parts.after} />
      ) : null}
      {lead ? null : toggle}
    </View>
  )
}
