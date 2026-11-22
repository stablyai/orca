// Ask a cloud bot for work from Orca: one message starts a conversation and its run.
import React, { useState } from 'react'
import { ArrowUp } from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Checkbox } from '@/components/ui/checkbox'
import { Label } from '@/components/ui/label'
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
  /** Resolves true once the server has the message. `noPr`: the run ends on its branch (pr=off). */
  onSend: (text: string, options: { noPr: boolean }) => Promise<boolean>
}): React.JSX.Element {
  const t = useTranslate()
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [noPr, setNoPr] = useState(false)
  const send = async (): Promise<void> => {
    const message = text.trim()
    if (!message || sending || disabled) {
      return
    }
    setSending(true)
    const sent = await onSend(message, { noPr })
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
          data-cloud-bot-autofocus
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
      {disabled ? (
        <p className="text-xs text-muted-foreground">{disabled}</p>
      ) : (
        <div className="flex items-center gap-2">
          <Checkbox
            id="cloud-bot-ask-no-pr"
            checked={noPr}
            onCheckedChange={(checked) => setNoPr(checked === true)}
          />
          <Label
            htmlFor="cloud-bot-ask-no-pr"
            className="text-xs font-normal text-muted-foreground"
          >
            {t('cloudBots.ask.noPr', 'Don’t open a PR; leave the work on its branch')}
          </Label>
        </div>
      )}
    </form>
  )
}
