import { useCallback, useRef, useState, type ComponentProps } from 'react'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useTranslate } from '@/i18n/use-translate'
import {
  nativeChatVisualActionText,
  type NativeChatVisualAction,
  type NativeChatVisualActionResult
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-action'
import { sendStructuredAgentSessionMessage } from '../../session/structured/delivery/structured-agent-session-message-sender'
import { NativeChatVisualFrame } from './NativeChatVisualFrame'
import { readNativeChatVisual } from './native-chat-visual-read-client'
import type { NativeChatVisualOwner } from './native-chat-visual-owner'

type PendingAction = {
  request: NativeChatVisualAction
  reply: (status: NativeChatVisualActionResult) => void
}

/** The generated frame only proposes values; a host-owned press sends them to its original chat. */
export function NativeChatInteractiveVisual({
  owner,
  file,
  ...frame
}: Omit<ComponentProps<typeof NativeChatVisualFrame>, 'onAction'> & {
  owner: NativeChatVisualOwner
  file: string
}): React.JSX.Element {
  const t = useTranslate()
  const current = useRef<PendingAction | null>(null)
  const completed = useRef(false)
  const sending = useRef(false)
  const [pending, setPending] = useState<PendingAction | null>(null)
  const [busy, setBusy] = useState(false)
  const [notice, setNotice] = useState('')
  const [uncertain, setUncertain] = useState(false)

  const propose = useCallback((request: NativeChatVisualAction, reply: PendingAction['reply']) => {
    if (current.current || completed.current || sending.current) {
      reply('busy')
      return
    }
    const action = { request, reply }
    current.current = action
    setPending(action)
    setNotice('')
  }, [])

  const dismiss = (): void => {
    if (sending.current) {
      return
    }
    current.current?.reply('dismissed')
    current.current = null
    setPending(null)
    setNotice('')
  }

  const send = async (): Promise<void> => {
    const action = current.current
    if (!action || sending.current || completed.current) {
      return
    }
    sending.current = true
    setBusy(true)
    setNotice('')
    try {
      const fresh = await readNativeChatVisual(
        { target: owner.target, sessionId: owner.sessionId, file },
        { fresh: true }
      )
      if (!fresh.ok || fresh.document.revision !== frame.document.revision) {
        setNotice(
          t(
            'components.native-chat.visualAction.changed',
            'The visual changed or is unavailable. Review its current version before sending.'
          )
        )
        return
      }
      const sent = sendStructuredAgentSessionMessage({
        target: owner.target,
        sessionId: owner.sessionId,
        text: nativeChatVisualActionText(file, action.request),
        delivery: 'queue-if-active',
        callerKeepsText: true
      })
      if (!sent) {
        setNotice(
          t(
            'components.native-chat.visualAction.busy',
            'Another message is being sent. Try again after it finishes.'
          )
        )
        return
      }
      const outcome = await sent.outcome
      if (outcome === 'recorded') {
        completed.current = true
        current.current = null
        setPending(null)
        action.reply('recorded')
        setNotice(
          t('components.native-chat.visualAction.recorded', 'Choices added to this conversation.')
        )
      } else if (outcome === 'unconfirmed') {
        completed.current = true
        setUncertain(true)
        action.reply('unconfirmed')
        setNotice(
          t(
            'components.native-chat.visualAction.unconfirmed',
            'Delivery is not confirmed. Check the conversation before sending these choices again.'
          )
        )
      } else {
        setNotice(
          t(
            'components.native-chat.visualAction.returned',
            'Choices were not sent. You can retry or cancel.'
          )
        )
      }
    } catch {
      setNotice(
        t(
          'components.native-chat.visualAction.failed',
          'Could not send these choices. Check the conversation before retrying.'
        )
      )
    } finally {
      sending.current = false
      setBusy(false)
    }
  }

  return (
    <>
      <NativeChatVisualFrame {...frame} onAction={propose} />
      {pending ? (
        <SecuritySurface>
          <section
            className="mt-2 rounded-md border bg-card p-3 text-sm text-card-foreground"
            aria-label={t(
              'components.native-chat.visualAction.confirmLabel',
              'Confirm visual response'
            )}
          >
            <p>
              {t(
                'components.native-chat.visualAction.confirm',
                'Send these values from {{file}} to this conversation?',
                { file }
              )}
            </p>
            <pre className="mt-2 max-h-48 overflow-auto scrollbar-sleek whitespace-pre-wrap break-all rounded-md bg-muted p-2 font-mono text-chat-code">
              {JSON.stringify(
                { action: pending.request.action, fields: pending.request.fields },
                null,
                2
              )}
            </pre>
            <div className="mt-2 flex gap-2">
              <Button size="sm" disabled={busy || uncertain} onClick={() => void send()}>
                {t('components.native-chat.visualAction.send', 'Send choices')}
              </Button>
              <Button variant="ghost" size="sm" disabled={busy} onClick={dismiss}>
                {t('common.cancel', 'Cancel')}
              </Button>
            </div>
          </section>
        </SecuritySurface>
      ) : null}
      {notice ? (
        <p role="status" className="mt-2 text-xs text-chat-foreground-faint">
          {notice}
        </p>
      ) : null}
    </>
  )
}
