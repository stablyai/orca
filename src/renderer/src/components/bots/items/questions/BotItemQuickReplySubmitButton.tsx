import { Button } from '@/components/ui/button'
import { useTranslate } from '@/i18n/use-translate'

/** Submits a pick-several question's checked replies and typed words together. */
export function BotItemQuickReplySubmitButton({
  action,
  disabled,
  onSubmit
}: {
  action: 'send' | 'next'
  disabled: boolean
  onSubmit: () => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-2 flex justify-end">
      <Button
        type="button"
        size="sm"
        variant={action === 'next' ? 'outline' : 'default'}
        className="shrink-0"
        disabled={disabled}
        onClick={onSubmit}
      >
        {action === 'next'
          ? t('components.native-chat.question.next', 'Next')
          : t('bots.items.ask.send', 'Send')}
      </Button>
    </div>
  )
}
