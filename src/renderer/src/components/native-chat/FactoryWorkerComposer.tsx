import { useState } from 'react'
import { Button } from '@/components/ui/button'
import { Textarea } from '@/components/ui/textarea'
import { translate } from '@/i18n/i18n'

/** Sends through core's checked worker channel; never writes bytes into the pane's PTY. */
export function FactoryWorkerComposer({
  ptyId,
  onSubmitted
}: {
  ptyId: string
  onSubmitted: () => void
}): React.JSX.Element {
  const [text, setText] = useState('')
  const [sending, setSending] = useState(false)
  const [refusal, setRefusal] = useState<string | null>(null)
  const canSend = !sending && text.trim().length > 0

  const submit = async (): Promise<void> => {
    const send = window.api.plugins.sendFactoryWorkerMessage
    if (!canSend || !send) {
      return
    }
    setSending(true)
    try {
      const result = await send({ ptyId, text })
      setRefusal(result.ok ? null : result.reason)
      if (result.ok) {
        setText('')
        onSubmitted()
      }
    } catch {
      setRefusal(
        translate(
          'components.native-chat.FactoryWorkerComposer.failed',
          'The message could not be sent. Check the Raw Terminal.'
        )
      )
    } finally {
      setSending(false)
    }
  }

  return (
    <form
      className="flex w-full flex-col gap-2 p-3"
      onSubmit={(event) => {
        event.preventDefault()
        void submit()
      }}
    >
      {refusal ? (
        <p role="alert" className="text-xs text-destructive">
          {refusal}
        </p>
      ) : null}
      <div className="flex items-end gap-2">
        <Textarea
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
              event.preventDefault()
              void submit()
            }
          }}
          rows={2}
          aria-label={translate(
            'components.native-chat.FactoryWorkerComposer.label',
            'Message to worker'
          )}
          placeholder={translate(
            'components.native-chat.FactoryWorkerComposer.placeholder',
            'Message this worker'
          )}
        />
        <Button type="submit" size="sm" disabled={!canSend}>
          {translate('components.native-chat.FactoryWorkerComposer.send', 'Send')}
        </Button>
      </div>
    </form>
  )
}
