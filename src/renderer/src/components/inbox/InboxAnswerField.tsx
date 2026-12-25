import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'
import { isImeOwnedKeyboardEvent } from '@/lib/text-input/ime/ime-composition-keyboard-event'

/** A card's typed answer: Enter sends (Shift+Enter breaks the line), as does Send once there are words. */
export function InboxAnswerField({
  value,
  onChange,
  onSend
}: {
  value: string
  onChange: (value: string) => void
  onSend: (text: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="mt-2 flex flex-col gap-2">
      <Textarea
        autoFocus
        value={value}
        aria-label={t('inbox.answerLabel', 'Your answer')}
        onChange={(event) => onChange(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && !event.shiftKey && !isImeOwnedKeyboardEvent(event)) {
            event.preventDefault()
            onSend(value)
          }
        }}
      />
      <Button size="xs" className="self-end" disabled={!value.trim()} onClick={() => onSend(value)}>
        {t('inbox.send', 'Send')}
      </Button>
    </div>
  )
}
