import { Button } from '@/components/ui/button'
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
  disabled,
  onConfirm
}: {
  label: string
  answered: boolean
  disabled: boolean
  onConfirm: () => void
}): React.JSX.Element {
  return (
    <Button
      type="button"
      variant={answered ? 'default' : 'outline'}
      size="sm"
      disabled={disabled}
      onClick={onConfirm}
      className={cn(
        'ml-auto h-auto min-h-8 max-w-full rounded-lg px-3 py-1 text-balance whitespace-normal wrap-anywhere focus-visible:border-transparent focus-visible:ring-2 focus-visible:ring-ring',
        !answered &&
          'border-question-option-border bg-transparent shadow-none hover:bg-foreground/5 dark:border-question-option-border dark:bg-transparent dark:hover:bg-foreground/5'
      )}
    >
      {label}
    </Button>
  )
}
