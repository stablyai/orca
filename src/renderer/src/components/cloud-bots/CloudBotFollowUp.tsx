// "Ask for changes" on a run's published task (DESIGN 13.17): the instructions continue the same
// task, so the bot pushes onto the same branch and the open pull request picks them up.
import React, { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate } from '@/i18n/use-translate'

/** The wire's cap on follow-up instructions. */
export const CLOUD_BOT_FOLLOW_UP_MAX = 4_000

export function CloudBotFollowUp({
  pending,
  onSend,
  defaultOpen = false
}: {
  pending: boolean
  /** Resolves true once the server took the instructions; the box closes then. */
  onSend: (instructions: string) => Promise<boolean>
  /** Fixtures open the box. */
  defaultOpen?: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const [open, setOpen] = useState(defaultOpen)
  const [text, setText] = useState('')
  const instructions = text.trim()
  if (!open) {
    return (
      <Button type="button" variant="outline" size="xs" onClick={() => setOpen(true)}>
        {t('cloudBots.followUp.open', 'Ask for changes')}
      </Button>
    )
  }
  const send = async (): Promise<void> => {
    if (await onSend(instructions)) {
      setText('')
      setOpen(false)
    }
  }
  return (
    <form
      className="w-full space-y-1.5"
      onSubmit={(event) => {
        event.preventDefault()
        if (instructions && !pending) {
          void send()
        }
      }}
    >
      <Textarea
        variant="compact"
        autoFocus
        rows={3}
        maxLength={CLOUD_BOT_FOLLOW_UP_MAX}
        value={text}
        disabled={pending}
        aria-label={t('cloudBots.followUp.label', 'Changes for the bot')}
        placeholder={t(
          'cloudBots.followUp.placeholder',
          'What should the bot change? It pushes to the same pull request.'
        )}
        onChange={(event) => setText(event.target.value)}
      />
      <div className="flex justify-end gap-1.5">
        <Button
          type="button"
          variant="ghost"
          size="xs"
          disabled={pending}
          onClick={() => {
            setText('')
            setOpen(false)
          }}
        >
          {t('cloudBots.followUp.cancel', 'Cancel')}
        </Button>
        <Button type="submit" size="xs" disabled={pending || !instructions}>
          {t('cloudBots.followUp.send', 'Send')}
        </Button>
      </div>
    </form>
  )
}
