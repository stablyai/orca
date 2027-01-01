import { Pressable, ScrollView, StyleSheet, Text, View } from 'react-native'
import { pressedStyle, radii, spacing, typography, type } from '../../../../theme/mobile-theme'
import { themedStyleSheet, useThemedStyles } from '../../../../theme/themed-styles'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { AskPrompt } from '#shared/native-chat/input/questions/native-chat-ask-types'
import { nativeChatQuestionOptionLabel } from '#shared/native-chat/input/questions/native-chat-question-option-label'
import { MobileNativeChatQuestionText } from '../../transcript/message-content/MobileNativeChatQuestionText'

function occurrenceEntries<T>(
  items: readonly T[],
  labelOf: (item: T) => string
): { key: string; item: T }[] {
  const seen = new Map<string, number>()
  return items.map((item) => {
    const label = labelOf(item)
    const count = seen.get(label) ?? 0
    seen.set(label, count + 1)
    return { key: `${count}:${label}`, item }
  })
}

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
  const hasQuestions = prompt.questions.length > 0
  return (
    <View style={styles.card}>
      {hasQuestions ? (
        /* Scrolls inside the slot's height cap, so the way to answer stays in view. */
        <ScrollView
          style={styles.questions}
          contentContainerStyle={styles.questionsContent}
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
        >
          {occurrenceEntries(prompt.questions, (q) => q.question).map(({ key, item: question }) => (
            <View key={key} style={styles.question}>
              {question.question ? (
                <MobileNativeChatQuestionText
                  tone="medium"
                  content={question.question}
                  renderImages={false}
                />
              ) : null}
              {occurrenceEntries(question.options, (opt) => opt.label).map(
                ({ key: optionKey, item: option }) => {
                  const shown = nativeChatQuestionOptionLabel(option.label)
                  return (
                    <View key={optionKey} style={styles.optionBlock}>
                      <Text style={styles.option}>
                        {'•  '}
                        {shown.shown}
                        {option.recommended || shown.recommended ? (
                          <Text style={styles.recommended}>
                            {'  '}
                            {t('chat.ask.recommended', 'Recommended')}
                          </Text>
                        ) : null}
                      </Text>
                      {option.description ? (
                        <Text style={styles.optionDescription}>{option.description}</Text>
                      ) : null}
                    </View>
                  )
                }
              )}
            </View>
          ))}
        </ScrollView>
      ) : null}
      <View style={[styles.footer, hasQuestions && styles.footerSeparated]}>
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
    </View>
  )
}

const stylesSheet = themedStyleSheet((colors) => ({
  // Shrinks under the prompt slot's cap so the question list scrolls instead of the card overflowing.
  card: {
    flexShrink: 1,
    minHeight: 0,
    marginHorizontal: spacing.lg,
    marginBottom: spacing.xsm,
    backgroundColor: colors.composerSurface,
    borderRadius: radii.menu,
    borderWidth: StyleSheet.hairlineWidth,
    borderColor: colors.floatingCardBorder,
    padding: spacing.lg,
    gap: spacing.sm
  },
  questions: { flexGrow: 0, flexShrink: 1 },
  questionsContent: { gap: spacing.sm },
  question: { minWidth: 0 },
  optionBlock: { marginTop: 2 },
  option: { color: colors.textSecondary, fontSize: typography.bodySize, flexShrink: 1 },
  optionDescription: {
    color: colors.textMuted,
    fontSize: typography.metaSize,
    marginLeft: spacing.md,
    marginTop: 1
  },
  // The phone's Recommended tag, as on the answerable ask's options.
  recommended: { ...type.badge, color: colors.statusGreen },
  footer: { flexShrink: 0, gap: spacing.sm },
  footerSeparated: {
    borderTopWidth: StyleSheet.hairlineWidth,
    borderTopColor: colors.borderSubtle,
    paddingTop: spacing.sm
  },
  explanation: { color: colors.textPrimary, fontSize: typography.bodySize },
  terminalButton: {
    minHeight: 48,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: colors.accentBlue,
    borderRadius: radii.button,
    paddingHorizontal: spacing.md
  },
  terminalButtonText: {
    color: colors.onAccent,
    ...type.button
  }
}))
