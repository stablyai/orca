import { Check, ChevronLeft, ChevronRight, MessageCircleQuestionMark, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { AskPrompt } from '../../../../../shared/native-chat/input/questions/native-chat-ask-types'
import { NativeChatPromptCollapseToggle } from './NativeChatPromptCollapse'

/** The card's accessible name: on a multi-step card, which step it is before the question. */
export function nativeChatQuestionCardLabel(
  t: Translate,
  question: AskPrompt['questions'][number],
  index: number,
  total: number
): string {
  if (total <= 1) {
    return question.question
  }
  return t(
    'components.native-chat.question.questionStepLabel',
    '{{value0}}, {{value1}} of {{value2}}',
    {
      value0: question.question,
      value1: index + 1,
      value2: total
    }
  )
}

export type NativeChatQuestionStep = { answered: boolean }

/** The card's band: what is being asked, where in a multi-step card, and fold/cancel. */
export function NativeChatQuestionCardHeader({
  steps,
  index,
  icon,
  question,
  disabled,
  cancelDisabled,
  onGoTo,
  onCollapse,
  onCancel
}: {
  steps: readonly NativeChatQuestionStep[]
  index: number
  icon: boolean
  question: React.ReactNode
  disabled: boolean
  cancelDisabled: boolean
  onGoTo: (index: number) => void
  onCollapse?: () => void
  /** Without it (nothing to dismiss) there is no ×. */
  onCancel?: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const total = steps.length
  const current = steps[index]!
  const hasActions = total > 1 || Boolean(onCollapse) || Boolean(onCancel)
  return (
    <div
      data-native-chat-dock-pinned
      // Its icon buttons take the options' focus outline, not the shared ring.
      className="@container/question-header flex min-h-9 shrink-0 items-start gap-1.5 bg-primary/9 py-2 pr-1.5 pl-3.5 text-xs text-foreground [&_button:focus-visible]:ring-0 [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-offset-2 [&_button:focus-visible]:outline-foreground/45 [&_button:focus-visible]:outline-solid"
    >
      {icon ? (
        <MessageCircleQuestionMark aria-hidden className="mt-0.75 size-3.5 shrink-0 text-primary" />
      ) : null}
      {/* Float header actions only when wide enough to keep a readable measure beside them; block markdown clears them. */}
      <div
        data-native-chat-dock-floor-lines={2}
        className="native-chat-question-card-question flow-root min-h-[1lh] min-w-0 flex-1 text-sm font-medium text-foreground"
      >
        {hasActions ? (
          <div
            className={
              total > 1
                ? 'mb-1 flex max-w-full flex-wrap items-center justify-end gap-1 text-xs @[25rem]/question-header:float-end @[25rem]/question-header:mb-0.5 @[25rem]/question-header:ms-2'
                : 'mb-1 flex max-w-full flex-wrap items-center justify-end gap-1 text-xs @[18rem]/question-header:float-end @[18rem]/question-header:mb-0.5 @[18rem]/question-header:ms-2'
            }
          >
            {total > 1 && current.answered ? (
              <Check
                aria-label={t('components.native-chat.question.answered', 'Answered')}
                className="size-3 shrink-0 text-status-success"
                strokeWidth={3}
              />
            ) : null}
            {total > 1 ? (
              <span className="shrink-0 font-medium whitespace-nowrap text-muted-foreground">
                {t('components.native-chat.question.stepOf', '{{value0}} of {{value1}}', {
                  value0: index + 1,
                  value1: total
                })}
              </span>
            ) : null}
            {total > 1 ? (
              <>
                <StepButton
                  label={t('components.native-chat.question.previous', 'Previous question')}
                  disabled={disabled || index === 0}
                  onClick={() => onGoTo(index - 1)}
                >
                  <ChevronLeft />
                </StepButton>
                <StepButton
                  label={t('components.native-chat.question.nextQuestion', 'Next question')}
                  disabled={disabled || index === total - 1}
                  onClick={() => onGoTo(index + 1)}
                >
                  <ChevronRight />
                </StepButton>
              </>
            ) : null}
            {onCollapse ? (
              <NativeChatPromptCollapseToggle expanded disabled={disabled} onToggle={onCollapse} />
            ) : null}
            {onCancel ? (
              <Button
                type="button"
                variant="muted-field-icon"
                size="icon-xs"
                onClick={onCancel}
                disabled={cancelDisabled}
                aria-label={t('components.native-chat.question.cancel', 'Cancel')}
              >
                <X />
              </Button>
            ) : null}
          </div>
        ) : null}
        <div
          data-native-chat-dock-content
          data-testid="native-chat-question-card-title"
          className="pe-2 [&_blockquote]:clear-both [&_pre]:clear-both [&_table]:clear-both"
        >
          {question}
        </div>
      </div>
    </div>
  )
}

function StepButton({
  label,
  disabled,
  onClick,
  children
}: {
  label: string
  disabled: boolean
  onClick: () => void
  children: React.ReactNode
}): React.JSX.Element {
  return (
    <Button
      type="button"
      variant="muted-field-icon"
      size="icon-xs"
      data-native-chat-question-step
      aria-label={label}
      disabled={disabled}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}
