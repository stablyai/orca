import { Button } from '@/components/ui/button'
import { translate } from '@/i18n/i18n'

export const CONFIRM_LABEL = {
  submit: () => translate('components.native-chat.question.send', 'Submit'),
  next: () => translate('components.native-chat.question.next', 'Next'),
  skip: () => translate('components.native-chat.question.skip', 'Skip')
} as const

/** Quiet Skip (outlined Skip and submit) until there is an answer, then a filled Submit/Next. */
export function NativeChatQuestionConfirmButton({
  label,
  tone,
  disabled,
  onConfirm
}: {
  label: string
  tone: 'quiet' | 'outline' | 'primary'
  disabled: boolean
  onConfirm: () => void
}): React.JSX.Element {
  return (
    <Button
      type="button"
      data-answers-request
      variant={tone === 'primary' ? 'default' : tone === 'outline' ? 'outline' : 'ghost-muted'}
      size="sm"
      disabled={disabled}
      onClick={onConfirm}
      className="ml-auto h-auto min-h-8 max-w-full whitespace-normal wrap-anywhere"
    >
      {label}
    </Button>
  )
}
