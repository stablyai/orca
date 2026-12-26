import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'
import { nativeChatQuestionOptionLabel } from '../../../../../shared/native-chat/input/questions/native-chat-question-option-label'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import { usePromptCardColumn } from './NativeChatPromptCollapse'
import { NativeChatQuestionText } from './NativeChatQuestionText'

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
export function NativeChatTerminalQuestionCard({
  prompt,
  onAnswerInTerminal
}: {
  prompt: AskPrompt
  onAnswerInTerminal?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const frame = usePromptCardColumn('px-3 pb-4 sm:px-4')
  const hasQuestions = prompt.questions.length > 0
  return (
    <div className="flex min-h-0 max-h-[60%] shrink flex-col bg-chat-pane [[data-native-chat-dock-fit~=dock]_[data-native-chat-dock]_&]:shrink-0 [[data-native-chat-dock-fit~=transcript]_[data-native-chat-dock]_&]:max-h-none">
      <div className={cn(frame.gutter, 'flex min-h-0 flex-col')}>
        <div
          data-native-chat-dock-clip
          className={cn(
            frame.column,
            'flex min-h-0 flex-col overflow-hidden rounded-lg border border-input bg-card p-3 shadow-xs'
          )}
        >
          {hasQuestions ? (
            /* Bounded by both pane height and viewport so the terminal action always stays in view. */
            <div
              data-native-chat-dock-floor-lines={2}
              className="min-h-0 max-h-[40vh] flex-1 space-y-3 overflow-y-auto text-sm scrollbar-sleek"
            >
              {occurrenceEntries(prompt.questions, (q) => q.question).map(
                ({ key, item: question }) => (
                  <div key={key} className="min-w-0">
                    {question.question ? (
                      <NativeChatQuestionText
                        content={question.question}
                        renderImages={false}
                        className="text-sm font-semibold break-words [overflow-wrap:anywhere] text-foreground [&_p]:my-0 [&_.native-chat-p+p]:mt-2"
                      />
                    ) : null}
                    {question.options.length > 0 ? (
                      <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-muted-foreground">
                        {occurrenceEntries(question.options, (opt) => opt.label).map(
                          ({ key: optionKey, item: option }) => {
                            const { shown, recommended } = nativeChatQuestionOptionLabel(
                              option.label
                            )
                            return (
                              <li
                                key={optionKey}
                                className="min-w-0 break-words [overflow-wrap:anywhere]"
                              >
                                <span>{shown}</span>
                                {option.recommended || recommended ? (
                                  <span className="ml-1.5 inline-block rounded-full bg-status-success/16 px-1.5 align-[1px] text-2xs leading-4 font-semibold whitespace-nowrap text-status-success">
                                    {t(
                                      'components.native-chat.question.recommended',
                                      'Recommended'
                                    )}
                                  </span>
                                ) : null}
                                {option.description ? (
                                  <span className="mt-0.5 block text-xs break-words [overflow-wrap:anywhere] text-muted-foreground">
                                    {option.description}
                                  </span>
                                ) : null}
                              </li>
                            )
                          }
                        )}
                      </ul>
                    ) : null}
                  </div>
                )
              )}
            </div>
          ) : null}
          <div
            data-native-chat-dock-pinned
            className={cn('shrink-0', hasQuestions && 'mt-3 border-t border-border pt-3')}
          >
            <p className="text-sm text-foreground">
              {t(
                'components.native-chat.question.terminalRequired',
                'Answer this OMP question in the terminal.'
              )}
            </p>
            <Button
              className="mt-3"
              size="sm"
              disabled={!onAnswerInTerminal}
              onClick={onAnswerInTerminal}
            >
              {t('components.native-chat.question.openTerminal', 'Answer in terminal')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}
