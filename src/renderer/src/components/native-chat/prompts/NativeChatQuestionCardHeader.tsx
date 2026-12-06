import { Check, ChevronLeft, ChevronRight, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { cn } from '@/lib/class-names'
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

/** A quiet label row (step, fold, cancel) over the question, like a banner on the composer. */
export function NativeChatQuestionCardHeader({
  steps,
  index,
  question,
  waiting,
  disabled,
  cancelDisabled,
  onGoTo,
  onCollapse,
  onCancel
}: {
  steps: readonly NativeChatQuestionStep[]
  index: number
  question: React.ReactNode
  /** The agent is blocked on this answer; otherwise it asked and kept working. */
  waiting: boolean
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
  return (
    <div
      data-native-chat-dock-pinned
      // Its icon buttons take the options' focus outline, not the shared ring.
      className="flex shrink-0 flex-col gap-1 pt-2 pr-1.5 pl-3.5 text-xs text-foreground [&_button:focus-visible]:ring-0 [&_button:focus-visible]:outline-2 [&_button:focus-visible]:outline-offset-2 [&_button:focus-visible]:outline-foreground/45 [&_button:focus-visible]:outline-solid"
    >
      {/* Wraps the controls under the label when the pane is too narrow for both. */}
      <div className="flex min-h-6 flex-wrap items-center gap-x-1.5">
        <span
          aria-hidden
          className={cn(
            'size-1.5 shrink-0 rounded-full',
            waiting ? 'bg-agent-question' : 'bg-muted-foreground'
          )}
        />
        <span className="min-w-[8ch] flex-1 truncate text-muted-foreground">
          {waiting
            ? t('components.native-chat.question.waiting', 'Waiting for your answer')
            : t('components.native-chat.question.asked', 'Agent asked')}
        </span>
        <div className="ml-auto flex shrink-0 items-center gap-1">
          {total > 1 && current.answered ? (
            <Check
              aria-label={t('components.native-chat.question.answered', 'Answered')}
              className="size-3 shrink-0 text-status-success"
              strokeWidth={3}
            />
          ) : null}
          {total > 1 ? (
            <span className="shrink-0 whitespace-nowrap text-muted-foreground tabular-nums">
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
      </div>
      {/* The question gets the room it needs: capping it (and fading the overflow) hid the reason it was asked. */}
      <div
        data-native-chat-dock-floor-lines={2}
        className="native-chat-question-card-question min-h-[1lh] overflow-y-auto pr-2 text-sm font-medium text-foreground scrollbar-sleek"
      >
        <div data-native-chat-dock-content data-testid="native-chat-question-card-title">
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
