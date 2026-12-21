import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'

export const CONFIRM_LABEL = {
  submit: () => translate('components.native-chat.question.send', 'Submit'),
  next: () => translate('components.native-chat.question.next', 'Next'),
  skip: () => translate('components.native-chat.question.skip', 'Skip')
} as const

/** Outlined Skip (or Skip and submit) until there is an answer, then a filled Submit/Next. */
export function NativeChatQuestionConfirmButton({
  label,
  answered,
  hugsLabel = false,
  enterHint,
  disabled,
  onConfirm
}: {
  label: string
  answered: boolean
  /** Sized to its label, not to 'Submit ↵'. */
  hugsLabel?: boolean
  /** Only where Enter confirms: it adds a line in a multiline answer and toggles a multi-select row. */
  enterHint: boolean
  disabled: boolean
  onConfirm: () => void
}): React.JSX.Element {
  return (
    <button
      type="button"
      disabled={disabled}
      onClick={onConfirm}
      className={cn(
        'ml-auto inline-flex min-h-8 max-w-full @max-[17rem]/question-footer:min-w-0 @max-[17rem]/question-footer:flex-[1_1_6em] @max-[17rem]/question-footer:px-2 items-center justify-center rounded-lg border px-3.5 py-1 text-balance wrap-anywhere text-[length:calc(var(--chat-ui-size,var(--text-sm))*13/14)] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground/45 disabled:cursor-default disabled:opacity-50',
        // min-w fits 'Submit ↵', so the answer field keeps its width when Skip turns into Submit.
        !hugsLabel && 'min-w-[min(100%,calc(var(--spacing)*23))]',
        answered
          ? 'border-primary bg-primary text-primary-foreground hover:bg-primary/90'
          : 'border-question-option-border text-foreground hover:bg-foreground/5'
      )}
    >
      {label}
      {enterHint ? (
        <span aria-hidden className="ml-1.5 text-2xs font-medium opacity-70">
          ↵
        </span>
      ) : null}
    </button>
  )
}
