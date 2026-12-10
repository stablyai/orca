import type { ReactNode } from 'react'
import { Pressable, ScrollView, Text, View } from 'react-native'
import { MessageCircleQuestion } from 'lucide-react-native'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { firstMarkdownPlainLine } from '../../../../../../src/shared/markdown/markdown-plain-line'
import { nativeChatQuestionOptionLabel } from '../../../../../../src/shared/native-chat/input/questions/native-chat-question-option-label'
import { LIST_ROW_PADDING } from '../../../../components/list/ListGroup'
import { pressedStyle, spacing, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileColors } from '../../../../theme/use-mobile-color-scheme'
import {
  ASK_CARD_PADDING,
  mobileNativeChatAskStylesSheet,
  TITLE_GLYPH_SIZE
} from './MobileNativeChatAsk.styles'
import {
  askScaledText,
  MobileNativeChatAskMark,
  MobileNativeChatAskRecommended
} from './MobileNativeChatAskOptionRow'

const MIN_TOUCH_TARGET = 44

/** The card at its lowest: the question on one line beside Send, and every option's name, two to a row. */
export function MobileNativeChatAskCompact({
  question,
  selected,
  disabled,
  onToggle,
  send,
  textScale
}: {
  question: AskPrompt['questions'][number]
  selected: readonly number[]
  disabled: boolean
  onToggle: (option: number) => void
  send: ReactNode
  textScale: number
}): React.JSX.Element {
  const card = useThemedStyles(mobileNativeChatAskStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const titleSize = askScaledText(type.rowTitle, textScale)
  return (
    <>
      <View style={styles.head}>
        <View style={card.titleMark}>
          <MessageCircleQuestion
            size={TITLE_GLYPH_SIZE}
            color={colors.agentQuestion}
            strokeWidth={2}
          />
        </View>
        <Text style={[card.title, titleSize, styles.headTitle]} numberOfLines={1}>
          {firstMarkdownPlainLine(question.question)}
        </Text>
        {send}
      </View>
      <ScrollView style={styles.scroll} keyboardShouldPersistTaps="always">
        <View style={[card.group, styles.grid]}>
          {question.options.map((option, at) => {
            const shown = nativeChatQuestionOptionLabel(option.label)
            const on = selected.includes(at)
            return (
              <Pressable
                key={`${at}:${option.label}`}
                accessibilityRole={question.multiSelect ? 'checkbox' : 'radio'}
                accessibilityState={{ checked: on, disabled }}
                accessibilityHint={option.description}
                disabled={disabled}
                onPress={() => onToggle(at)}
                style={({ pressed }) => [styles.cell, pressed && pressedStyle]}
              >
                <MobileNativeChatAskMark selected={on} multi={question.multiSelect} />
                <Text style={[card.rowTitle, titleSize, styles.cellLabel]} numberOfLines={2}>
                  {shown.shown}
                </Text>
                {option.recommended || shown.recommended ? (
                  <MobileNativeChatAskRecommended />
                ) : null}
              </Pressable>
            )
          })}
        </View>
      </ScrollView>
    </>
  )
}

const stylesSheet = themedStyleSheet(() => ({
  head: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.md,
    paddingTop: spacing.xs,
    paddingLeft: ASK_CARD_PADDING + LIST_ROW_PADDING,
    paddingRight: ASK_CARD_PADDING
  },
  headTitle: { flex: 1, minWidth: 0 },
  scroll: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: spacing.xs,
    marginHorizontal: ASK_CARD_PADDING,
    marginBottom: ASK_CARD_PADDING
  },
  cell: {
    width: '50%',
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: MIN_TOUCH_TARGET,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.xs
  },
  cellLabel: { flexShrink: 1 }
}))
