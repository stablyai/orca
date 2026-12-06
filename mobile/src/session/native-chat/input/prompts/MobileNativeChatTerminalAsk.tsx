import { Button } from '../../../../ui/components/Button'
import { Text } from '../../../../ui/components/Text'
import { cn, ScrollView, View } from '../../../../ui/primitives'
import { useMobileTranslation } from '../../../../i18n/use-mobile-translation'
import type { AskPrompt } from '../../../../../../src/shared/native-chat/input/questions/native-chat-ask-types'
import { nativeChatQuestionOptionLabel } from '../../../../../../src/shared/native-chat/input/questions/native-chat-question-option-label'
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
  const t = useMobileTranslation()
  const hasQuestions = prompt.questions.length > 0
  return (
    // Shrinks under the prompt slot's cap so the question list scrolls instead of the card overflowing.
    <View className="min-h-0 shrink gap-2 border-t-[0.5px] border-separator bg-card p-3">
      {hasQuestions ? (
        /* Scrolls inside the slot's height cap, so the way to answer stays in view. */
        <ScrollView
          className="shrink grow-0"
          contentContainerClassName="gap-2"
          nestedScrollEnabled
          keyboardShouldPersistTaps="handled"
        >
          {occurrenceEntries(prompt.questions, (q) => q.question).map(({ key, item: question }) => (
            <View key={key} className="min-w-0">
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
                    <View key={optionKey} className="mt-0.5">
                      <Text variant="subhead" tone="muted" className="shrink">
                        {'•  '}
                        {shown.shown}
                        {option.recommended || shown.recommended ? (
                          // The phone's Recommended tag, as on the answerable ask's options.
                          <Text variant="caption" weight="semibold" tone="success">
                            {'  '}
                            {t('chat.ask.recommended', 'Recommended')}
                          </Text>
                        ) : null}
                      </Text>
                      {option.description ? (
                        <Text variant="caption" tone="muted" className="mt-px ml-3">
                          {option.description}
                        </Text>
                      ) : null}
                    </View>
                  )
                }
              )}
            </View>
          ))}
        </ScrollView>
      ) : null}
      <View
        className={cn('shrink-0 gap-2', hasQuestions && 'border-t-[0.5px] border-separator pt-2')}
      >
        <Text variant="subhead">
          {t('chat.promptCard.terminalExplanation', 'Answer this OMP question in the terminal.')}
        </Text>
        <Button
          label={t('chat.promptCard.answerInTerminal', 'Answer in terminal')}
          disabled={!onAnswerInTerminal}
          onPress={onAnswerInTerminal}
          className="self-start"
        />
      </View>
    </View>
  )
}
