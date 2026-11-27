import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'
import { nativeChatQuestionOptionLabel } from '../../../../../shared/native-chat/input/questions/native-chat-question-option-label'
import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'
import { NativeChatQuestionText } from './NativeChatQuestionText'

/** OMP answers its asks in the terminal, so the card shows them as text with nothing to pick. */
export function NativeChatTerminalQuestionCard({
  prompt,
  onAnswerInTerminal
}: {
  prompt: AskPrompt
  onAnswerInTerminal?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="shrink-0 bg-chat-pane">
      <div className="mx-auto w-full max-w-(--chat-content-max-width) px-3 pt-2 pb-4 sm:px-4">
        <div className="rounded-lg border border-input bg-card p-3 shadow-xs">
          {/* Capped so a long form scrolls while the way to answer stays in view. */}
          <div className="max-h-[40vh] space-y-3 overflow-y-auto scrollbar-sleek">
            {prompt.questions.map((question, index) => (
              // oxlint-disable-next-line react-doctor/no-array-index-as-key -- Questions are positional and a prompt never reorders them.
              <div key={index}>
                <NativeChatQuestionText
                  content={question.question}
                  className="text-sm font-semibold break-words text-foreground [&_p]:my-0 [&_p+p]:mt-2"
                />
                {question.options.length > 0 ? (
                  <ul className="mt-1 list-disc space-y-0.5 pl-5 text-sm text-muted-foreground">
                    {question.options.map((option, optionIndex) => {
                      const { shown, recommended } = nativeChatQuestionOptionLabel(option.label)
                      return (
                        <li key={optionIndex} className="break-words">
                          {shown}
                          {option.recommended || recommended ? (
                            <span className="ml-1.5 inline-block rounded-full bg-status-success/16 px-1.5 align-[1px] text-2xs leading-4 font-semibold whitespace-nowrap text-status-success">
                              {t('components.native-chat.question.recommended', 'Recommended')}
                            </span>
                          ) : null}
                        </li>
                      )
                    })}
                  </ul>
                ) : null}
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm text-foreground">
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
  )
}
