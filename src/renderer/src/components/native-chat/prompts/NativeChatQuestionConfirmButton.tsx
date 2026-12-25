import { Button } from '@/components/ui/button'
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
      className="ml-auto h-auto min-h-8 max-w-full py-1 whitespace-normal wrap-anywhere"
    >
      {label}
    </Button>
  )
}
