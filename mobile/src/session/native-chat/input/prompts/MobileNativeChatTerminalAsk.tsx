import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { pressedStyle, radii, spacing, typography } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { nativeChatQuestionOptionLabel } from '../../../../../../src/shared/native-chat/input/questions/native-chat-question-option-label'
import { MobileNativeChatQuestionText } from '../../transcript/message-content/MobileNativeChatQuestionText'

/** OMP answers its asks in the terminal, so the card shows them as text with nothing to pick. */
export function MobileNativeChatTerminalAsk({
  prompt,
  onAnswerInTerminal
}: {
  prompt: AskPrompt
  onAnswerInTerminal?: () => void
}): React.JSX.Element {
  const styles = useThemedStyles(stylesSheet)
  const t = useMobileTranslation()
  return (
    <View style={styles.card}>
      {/* Scrolls inside the slot's height cap, so the way to answer stays in view. */}
      <ScrollView style={styles.questions} contentContainerStyle={styles.questionsContent}>
        {prompt.questions.map((question, index) => (
          // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Questions are positional and a prompt never reorders them.
          <View key={index}>
            <MobileNativeChatQuestionText tone="medium" content={question.question} />
            {question.options.map((option, optionIndex) => {
              const shown = nativeChatQuestionOptionLabel(option.label)
              return (
                <Text key={optionIndex} style={styles.option}>
                  {'•  '}
                  {shown.shown}
                  {option.recommended || shown.recommended ? (
                    <Text style={styles.recommended}>
                      {'  '}
                      {t('chat.ask.recommended', 'Recommended')}
                    </Text>
                  ) : null}
                </Text>
              )
            })}
          </View>
        ))}
      </ScrollView>
      <Text style={styles.explanation}>
        {t('chat.promptCard.terminalExplanation', 'Answer this OMP question in the terminal.')}
      </Text>
      <Pressable
        accessibilityRole="button"
        accessibilityLabel={t('chat.promptCard.answerInTerminal', 'Answer in terminal')}
        accessibilityState={{ disabled: !onAnswerInTerminal }}
        disabled={!onAnswerInTerminal}
        onPress={onAnswerInTerminal}
        style={({ pressed }) => [styles.terminalButton, pressed && pressedStyle]}
      >
        <Text style={styles.terminalButtonText}>
          {t('chat.promptCard.answerInTerminal', 'Answer in terminal')}
        </Text>
      </Pressable>
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Shrinks under the prompt slot's cap so the question list scrolls instead of the card overflowing.
  card: {
    flexShrink: 1,
    minHeight: 0,
    backgroundColor: colors.chatPanel,
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
    padding: spacing.md,
    gap: spacing.sm
  },
  questions: { flexGrow: 0, flexShrink: 1 },
  questionsContent: { gap: spacing.sm },
  option: { color: colors.textSecondary, fontSize: typography.bodySize, marginTop: 2 },
  // The phone's Recommended tag, as on the answerable ask's options.
  recommended: { color: colors.statusGreen, fontSize: 11, fontWeight: '700' },
  explanation: { color: colors.textPrimary, fontSize: typography.bodySize },
  terminalButton: {
    alignSelf: 'flex-start',
    minHeight: 44,
    justifyContent: 'center',
    backgroundColor: colors.surfaceBright,
    borderRadius: radii.control,
    paddingHorizontal: spacing.md
  },
  terminalButtonText: {
    color: colors.bgBase,
    fontSize: typography.bodySize,
    fontWeight: '600'
  }
}))
