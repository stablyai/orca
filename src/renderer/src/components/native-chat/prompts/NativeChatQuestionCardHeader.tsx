import type { RefObject } from 'react'
import { ChevronRight, X } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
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

const HEADER_FOCUS_CLASSES =
  '[&_button:focus-visible]:border-transparent [&_button:focus-visible]:ring-2 [&_button:focus-visible]:ring-ring [&_button:focus-visible]:ring-inset'

/** The card's header: quiet step count, forward + fold/cancel on multi-step, or question sharing its row with fold/cancel on single-step. */
export function NativeChatQuestionCardHeader({
  index,
  total,
  question,
  disabled,
  cancelDisabled,
  onNext,
  onCollapse,
  onCancel,
  headerRef
}: {
  index: number
  total: number
  question: React.ReactNode
  disabled: boolean
  cancelDisabled: boolean
  /** Moves on without answering; submitting still returns to a required question. */
  onNext: () => void
  onCollapse?: () => void
  /** Without it (nothing to dismiss) there is no ×. */
  onCancel?: () => void
  headerRef?: RefObject<HTMLDivElement | null>
}): React.JSX.Element {
  const t = useTranslate()
  const nextLabel = t('components.native-chat.question.nextQuestion', 'Next question')
  const actions =
    onCollapse || onCancel ? (
      <div className="flex shrink-0 items-center gap-0.5 text-muted-foreground [&_svg]:size-4!">
        {onCollapse ? (
          <NativeChatPromptCollapseToggle expanded disabled={disabled} onToggle={onCollapse} />
        ) : null}
        {onCancel ? (
          <Button
            type="button"
            variant="ghost"
            size="icon-xs"
            onClick={onCancel}
            disabled={cancelDisabled}
            aria-label={t('components.native-chat.question.cancel', 'Cancel')}
          >
            <X className="size-4" />
          </Button>
        ) : null}
      </div>
    ) : null

  const title = (
    <div
      data-native-chat-dock-floor-lines={2}
      className={cn(
        'native-chat-question-card-question min-h-[1lh] min-w-0 text-sm font-medium text-foreground',
        total > 1 ? 'px-4 pt-1 pb-2' : 'flex-1'
      )}
    >
      <div data-native-chat-dock-content data-testid="native-chat-question-card-title">
        {question}
      </div>
    </div>
  )
  return total > 1 ? (
    <div
      ref={headerRef}
      data-native-chat-dock-pinned
      className={cn('shrink-0', HEADER_FOCUS_CLASSES)}
    >
      <div className="flex items-center justify-between gap-2 pt-2.5 pr-3 pb-0.5 pl-4">
        <div className="flex items-center gap-0.5 text-muted-foreground">
          <span
            dir="ltr"
            data-native-chat-question-count
            className="text-xs font-normal whitespace-nowrap text-muted-foreground tabular-nums"
          >
            <span aria-hidden="true">{`${index + 1} / ${total}`}</span>
            <span className="sr-only">
              {t('components.native-chat.question.stepOf', '{{value0}} of {{value1}}', {
                value0: index + 1,
                value1: total
              })}
            </span>
          </span>
          <Tooltip>
            <TooltipTrigger asChild>
              <Button
                type="button"
                variant="ghost"
                size="icon-xs"
                aria-label={nextLabel}
                disabled={disabled || index === total - 1}
                onClick={onNext}
              >
                <ChevronRight className="size-4" />
              </Button>
            </TooltipTrigger>
            <TooltipContent side="top" sideOffset={4}>
              {nextLabel}
            </TooltipContent>
          </Tooltip>
        </div>
        {actions}
      </div>
      {title}
    </div>
  ) : (
    <div
      ref={headerRef}
      data-native-chat-dock-pinned
      className={cn(
        'flex shrink-0 items-start gap-2 pt-3 pb-1.5 pl-4',
        actions ? 'pr-3' : 'pr-4',
        HEADER_FOCUS_CLASSES
      )}
    >
      {title}
      {actions ? <div className="-mt-0.5 flex shrink-0 items-center">{actions}</div> : null}
    </div>
  )
}
