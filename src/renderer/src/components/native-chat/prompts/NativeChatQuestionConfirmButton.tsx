import { cn } from '@/lib/class-names'
import { translate } from '@/i18n/i18n'

export const CONFIRM_LABEL = {
  submit: () => translate('components.native-chat.question.send', 'Submit'),
  next: () => translate('components.native-chat.question.next', 'Next'),
  skip: () => translate('components.native-chat.question.skip', 'Skip')
} as const

/** A quiet Skip (or Skip and submit) until there is an answer, then a filled Submit/Next. */
export function NativeChatQuestionConfirmButton({
  label,
  answered,
  enterHint,
  disabled,
  onConfirm
}: {
  label: string
  answered: boolean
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
        // min-w fits 'Submit ↵', so the footer holds still when Skip turns into Submit.
        'inline-flex h-7 min-w-20 shrink-0 items-center justify-center whitespace-nowrap rounded-lg px-3 text-[length:calc(var(--chat-ui-size,var(--text-sm))*13/14)] font-semibold transition-colors focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-foreground/45 disabled:cursor-default disabled:opacity-50',
        answered
          ? 'bg-primary text-primary-foreground hover:bg-primary/90'
          : 'text-muted-foreground hover:bg-foreground/5 hover:text-foreground'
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
