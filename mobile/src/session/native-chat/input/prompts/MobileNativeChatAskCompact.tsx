import { useState, type ReactNode } from 'react'
import { Pressable, ScrollView, Text, View, useWindowDimensions } from 'react-native'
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
/** Send's pill, which sits on the question's first line. */
const SEND_HEIGHT = 36

/** The card at its lowest: the question in up to two lines with Send on the first, and every option's
 *  name, two to a row upright and three on its side; a name too long for its cell takes a wider one. */
export function MobileNativeChatAskCompact({
  question,
  selected,
  disabled,
  onToggle,
  send,
  progress,
  textScale
}: {
  question: AskPrompt['questions'][number]
  selected: readonly number[]
  disabled: boolean
  onToggle: (option: number) => void
  send: ReactNode
  /** Which question of several this is, "1/2", quietly before its words; null for one. */
  progress: string | null
  textScale: number
}): React.JSX.Element {
  const card = useThemedStyles(mobileNativeChatAskStylesSheet)
  const styles = useThemedStyles(stylesSheet)
  const colors = useMobileColors()
  const window = useWindowDimensions()
  const columns = window.width > window.height ? 3 : 2
  // Cells each name has outgrown at this column count, keyed so a new count measures afresh.
  const [spans, setSpans] = useState<Record<string, number>>({})
  const titleSize = askScaledText(type.rowTitle, textScale)
  // The question's first line, the glyph and Send share one centre line.
  const lineHeight = type.rowTitle.lineHeight * textScale
  const line = Math.max(SEND_HEIGHT, lineHeight)
  return (
    <>
      <View style={styles.head}>
        <View style={[card.titleMark, { marginTop: (line - type.rowTitle.lineHeight) / 2 }]}>
          <MessageCircleQuestion
            size={TITLE_GLYPH_SIZE}
            color={colors.agentQuestion}
            strokeWidth={2}
          />
        </View>
        <Text
          style={[card.title, titleSize, styles.headTitle, { marginTop: (line - lineHeight) / 2 }]}
          numberOfLines={2}
          lineBreakStrategyIOS="hangul-word"
        >
          {progress ? <Text style={styles.progress}>{`${progress} `}</Text> : null}
          {firstMarkdownPlainLine(question.question)}
        </Text>
        <View style={{ marginTop: (line - SEND_HEIGHT) / 2 }}>{send}</View>
      </View>
      {/* Keyed by its step and question, so the next step's options start at the top. */}
      <ScrollView
        key={`${progress}:${question.question}`}
        style={styles.scroll}
        keyboardShouldPersistTaps="always"
      >
        <View style={[card.group, styles.grid]}>
          {question.options.map((option, at) => {
            const shown = nativeChatQuestionOptionLabel(option.label)
            const on = selected.includes(at)
            const key = `${columns}:${at}:${option.label}`
            const span = spans[key] ?? 1
            return (
              <Pressable
                key={`${at}:${option.label}`}
                accessibilityRole={question.multiSelect ? 'checkbox' : 'radio'}
                accessibilityState={{ checked: on, disabled }}
                accessibilityHint={option.description}
                disabled={disabled}
                onPress={() => onToggle(at)}
                style={({ pressed }) => [
                  styles.cell,
                  textScale !== 1 && {
                    minHeight: Math.max(MIN_TOUCH_TARGET, MIN_TOUCH_TARGET * textScale)
                  },
                  { width: `${(span / columns) * 100}%` },
                  pressed && pressedStyle
                ]}
              >
                <MobileNativeChatAskMark selected={on} multi={question.multiSelect} />
                <Text
                  style={[card.rowTitle, titleSize, styles.cellLabel]}
                  numberOfLines={span < columns ? undefined : 2}
                  lineBreakStrategyIOS="hangul-word"
                  onTextLayout={(event) => {
                    if (event.nativeEvent.lines.length > 1 && span < columns) {
                      setSpans((was) => ({ ...was, [key]: span + 1 }))
                    }
                  }}
                >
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

const stylesSheet = themedStyleSheet((colors) => ({
  head: {
    flexDirection: 'row',
    alignItems: 'flex-start',
    gap: spacing.md,
    paddingTop: spacing.xs,
    paddingLeft: ASK_CARD_PADDING + LIST_ROW_PADDING,
    paddingRight: ASK_CARD_PADDING
  },
  headTitle: { flex: 1, minWidth: 0 },
  progress: { fontWeight: '400', color: colors.textMuted },
  scroll: { flexGrow: 0, flexShrink: 1, minHeight: 0 },
  grid: {
    flexDirection: 'row',
    flexWrap: 'wrap',
    marginTop: spacing.xs,
    marginHorizontal: ASK_CARD_PADDING,
    marginBottom: ASK_CARD_PADDING
  },
  cell: {
    flexDirection: 'row',
    alignItems: 'center',
    gap: spacing.sm,
    minHeight: MIN_TOUCH_TARGET,
    paddingHorizontal: LIST_ROW_PADDING,
    paddingVertical: spacing.xs
  },
  cellLabel: { flexShrink: 1 }
}))
