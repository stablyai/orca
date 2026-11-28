import { useCallback, useRef, useState, type ComponentProps } from 'react'
import { Button } from '@/components/ui/button'
import { SecuritySurface } from '@/components/ui/security-surface'
import { useTranslate } from '@/i18n/use-translate'
import type {
  NativeChatVisualAction,
  NativeChatVisualActionResult
} from '../../../../../../shared/native-chat/visuals/native-chat-visual-action'
import { NativeChatVisualFrame } from './NativeChatVisualFrame'
import { sendNativeChatVisualAction } from './send-native-chat-visual-action'
import { useNativeChatPaneMountedRef } from '../../pane/ownership/native-chat-pane-lifetime'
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
  const mounted = useNativeChatPaneMountedRef()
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
    const outcome = await sendNativeChatVisualAction({
      identity: { target: owner.target, sessionId: owner.sessionId, file },
      revision: frame.document.revision,
      request: action.request,
      isCurrent: () => mounted.current
    })
    sending.current = false
    if (outcome === 'retired') {
      action.reply('dismissed')
      if (mounted.current) {
        current.current = null
        setPending(null)
        setBusy(false)
      }
      return
    }
    if (!mounted.current) {
      return
    }
    setBusy(false)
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
    } else if (outcome === 'changed') {
      setNotice(
        t(
          'components.native-chat.visualAction.changed',
          'The visual changed or is unavailable. Review its current version before sending.'
        )
      )
    } else if (outcome === 'busy') {
      setNotice(
        t(
          'components.native-chat.visualAction.busy',
          'Another message is being sent. Try again after it finishes.'
        )
      )
    } else if (outcome === 'failed') {
      setNotice(
        t(
          'components.native-chat.visualAction.failed',
          'Could not send these choices. Check the conversation before retrying.'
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
