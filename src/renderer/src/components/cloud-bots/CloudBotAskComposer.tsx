// Ask a cloud bot for work from Orca: one message starts a conversation and its run.
import React, { useRef, useState } from 'react'
import { ArrowUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { isScreenSubmitShortcut } from '@/lib/keyboard/screen-submit-shortcut'
import { useTranslate } from '@/i18n/use-translate'

export function CloudBotAskComposer({
  botName,
  disabled,
  onSend
}: {
  botName: string
  /** Why it can't take a request now (paused, no login), shown in place of the hint. */
  disabled?: string | null
  /** Resolves true once the server has the message. */
  onSend: (text: string) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const ref = useRef<HTMLTextAreaElement>(null)
  const send = async (): Promise<void> => {
    const message = text.trim()
    if (!message || sending || disabled) {
      return
    }
    setSending(true)
    const sent = await onSend(message)
    setSending(false)
    if (sent) {
      setText('')
    }
  }
  return (
    <form
      className="space-y-1"
      onSubmit={(event) => {
        event.preventDefault()
        void send()
      }}
    >
      <div className="relative">
        <Textarea
          ref={ref}
          rows={2}
          value={text}
          disabled={Boolean(disabled) || sending}
          aria-label={t('cloudBots.ask.label', 'Ask {{name}}', { name: botName })}
          placeholder={t('cloudBots.ask.placeholder', 'Ask {{name}} to…', { name: botName })}
          className="resize-none pr-10"
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (isScreenSubmitShortcut(event)) {
              event.preventDefault()
              void send()
            }
          }}
        />
        <Button
          type="submit"
          size="icon-sm"
          className="absolute right-1.5 bottom-1.5"
          disabled={!text.trim() || sending || Boolean(disabled)}
          aria-label={t('cloudBots.ask.send', 'Send')}
        >
          <ArrowUp />
        </Button>
      </div>
      {disabled ? <p className="text-xs text-muted-foreground">{disabled}</p> : null}
    </form>
  )
}
