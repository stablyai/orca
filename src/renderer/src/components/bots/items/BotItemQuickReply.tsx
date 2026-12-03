import { useId, useLayoutEffect, useRef, useState, type FormEvent } from 'react'
import { toast } from 'sonner'
import { sendStructuredAgentSessionMessage } from '@/components/native-chat/session/structured/delivery/structured-agent-session-message-sender'
import { Button } from '@/components/ui/button'
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover'
import { Textarea } from '@/components/ui/textarea'
import { useTranslate, type Translate } from '@/i18n/use-translate'
import type { BotOnHost } from '@/lib/bot-hosts'
import { useLatestHandler } from '@/lib/use-latest-handler'
import {
  locateBotItemQuickReplyRecipient,
  sameBotItemQuickReplyRecipient
} from './bot-item-quick-reply-recipient'

type Assignment = { id: string; name: string; unavailable: boolean }
type Lookup = Awaited<ReturnType<typeof locateBotItemQuickReplyRecipient>> | 'checking'
type SendNotice = 'changed' | 'failed' | 'unconfirmed'

function sendNoticeText(notice: SendNotice | null, t: Translate): string | undefined {
  switch (notice) {
    case 'changed':
      return t('bots.items.quickReply.changed', 'The recipient changed. Review it before sending.')
    case 'failed':
      return t(
        'bots.items.quickReply.failed',
        'Could not send the reply. Your draft is still here.'
      )
    case 'unconfirmed':
      return t(
        'bots.items.quickReply.unconfirmed',
        'Delivery could not be confirmed. Check the recipient chat for your reply.'
      )
    case null:
      return undefined
  }
}

export function BotItemQuickReply({
  bot,
  assignment,
  originalSessionId,
  originalName,
  tabbable
}: {
  bot: BotOnHost
  assignment: Assignment | null
  originalSessionId: string | undefined
  originalName: string
  tabbable: boolean
}): React.JSX.Element | null {
  const t = useTranslate()
  const id = useId()
  const textarea = useRef<HTMLTextAreaElement>(null)
  const request = useRef<AbortController | null>(null)
  const busy = useRef(false)
  const [openScope, setOpenScope] = useState<string | null>(null)
  const [lookup, setLookup] = useState<Lookup>('checking')
  const [draft, setDraft] = useState('')
  const [pending, setPending] = useState(false)
  const [notice, setNotice] = useState<SendNotice | null>(null)
  const [unconfirmed, setUnconfirmed] = useState(false)
  const [ambiguousReplies, setAmbiguousReplies] = useState<ReadonlySet<string>>(new Set())
  const scope = JSON.stringify([
    bot.hostId,
    assignment?.id,
    assignment?.unavailable,
    originalSessionId
  ])
  const currentScope = useLatestHandler(() => scope)
  const hasAssignment = assignment !== null
  const open = hasAssignment && openScope !== null
  const changed = openScope !== scope || !assignment
  const recipient = typeof lookup === 'object' ? lookup : null
  const text = draft.trim()
  const replyKey = recipient ? JSON.stringify([recipient.sessionId, text]) : null
  const duplicate = replyKey !== null && ambiguousReplies.has(replyKey)
  const error =
    duplicate && !unconfirmed
      ? t('bots.items.quickReply.duplicate', 'The same reply may already have been delivered.')
      : sendNoticeText(unconfirmed ? 'unconfirmed' : notice, t)
  const title = t('bots.items.quickReply.title', 'Quick reply')

  useLayoutEffect(() => () => request.current?.abort(), [])
  useLayoutEffect(() => {
    if (!hasAssignment) {
      request.current?.abort()
      request.current = null
      setOpenScope(null)
      setNotice(null)
    }
  }, [hasAssignment])

  function locate(signal: AbortSignal): Promise<Exclude<Lookup, 'checking'>> {
    if (!assignment) {
      return Promise.resolve('unavailable')
    }
    return locateBotItemQuickReplyRecipient({
      bot,
      dispatchId: assignment.id,
      dispatchUnavailable: assignment.unavailable,
      originalSessionId,
      signal
    })
  }

  function checkRecipient(signal: AbortSignal): void {
    setLookup('checking')
    void locate(signal).then((result) => {
      if (!signal.aborted) {
        setLookup(result)
      }
    })
  }

  function close(): void {
    request.current?.abort()
    request.current = null
    setOpenScope(null)
    setNotice(null)
  }

  function onOpenChange(next: boolean): void {
    if (busy.current) {
      return
    }
    if (!next) {
      close()
    } else if (assignment) {
      const controller = new AbortController()
      request.current = controller
      setOpenScope(scope)
      checkRecipient(controller.signal)
    }
  }

  function startNewReply(): void {
    setDraft('')
    setUnconfirmed(false)
    setNotice(null)
    textarea.current?.focus()
  }

  function submit(event: FormEvent<HTMLFormElement>): void {
    event.preventDefault()
    const signal = request.current?.signal
    if (
      busy.current ||
      !signal ||
      signal.aborted ||
      changed ||
      !recipient ||
      !text ||
      unconfirmed ||
      duplicate ||
      !replyKey
    ) {
      return
    }
    const markUnconfirmed = (): void => {
      setAmbiguousReplies((previous) => new Set([...previous, replyKey]))
      setUnconfirmed(true)
    }
    busy.current = true
    setPending(true)
    setNotice(null)
    void locate(signal)
      .then(async (verified) => {
        if (signal.aborted || currentScope() !== scope) {
          return
        }
        if (typeof verified !== 'object' || !sameBotItemQuickReplyRecipient(recipient, verified)) {
          setLookup(verified)
          if (typeof verified === 'object') {
            setNotice('changed')
          }
          return
        }
        const sending = sendStructuredAgentSessionMessage({
          target: verified.target,
          sessionId: verified.sessionId,
          text,
          callerKeepsText: true,
          delivery: 'queue-if-active'
        })
        const outcome = await sending?.outcome
        if (outcome === 'recorded') {
          setDraft('')
          close()
          toast.success(t('bots.items.quickReply.accepted', 'Reply accepted'))
        } else if (outcome === 'unconfirmed' || outcome === 'dropped') {
          markUnconfirmed()
        } else {
          setNotice('failed')
        }
      })
      .catch(markUnconfirmed)
      .finally(() => {
        busy.current = false
        setPending(false)
      })
  }

  if (!assignment) {
    return null
  }
  const recipientText = changed
    ? t(
        'bots.items.quickReply.assignmentChanged',
        'The assignment changed. Reopen to check the recipient.'
      )
    : recipient?.kind === 'assignment'
      ? t('bots.items.quickReply.worker', 'Worker · {{name}}', { name: assignment.name })
      : recipient?.kind === 'original'
        ? t('bots.items.quickReply.original', 'Original item chat · {{name}}', {
            name: originalName
          })
        : lookup === 'checking'
          ? t('bots.items.quickReply.checking', 'Checking recipient…')
          : lookup === 'unverified'
            ? t('bots.items.quickReply.unverified', 'Could not verify the assignment chat.')
            : t('bots.items.quickReply.unavailable', 'No reply chat is available.')
  return (
    <Popover open={open} onOpenChange={onOpenChange}>
      <PopoverTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="xs-compact"
          tabIndex={tabbable ? undefined : -1}
        >
          {title}
        </Button>
      </PopoverTrigger>
      <PopoverContent
        side="right"
        align="start"
        collisionPadding={8}
        wheelScroll
        aria-labelledby={`${id}-title`}
        className="w-72 max-w-[var(--radix-popover-content-available-width)]"
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          textarea.current?.focus()
        }}
      >
        <form
          className="scrollbar-sleek flex max-h-[var(--radix-popover-content-available-height)] flex-col gap-3 overflow-y-auto p-3"
          onSubmit={submit}
        >
          <h3 id={`${id}-title`} className="text-sm font-medium">
            {title}
          </h3>
          <div
            id={`${id}-recipient`}
            role="status"
            className="min-w-0 break-words text-xs text-muted-foreground"
          >
            <div>{t('bots.items.quickReply.recipient', 'Recipient')}</div>
            <div
              className="font-medium text-foreground"
              title={recipient?.kind === 'assignment' ? assignment?.id : undefined}
            >
              {recipientText}
            </div>
            {!changed && recipient?.kind === 'original' && (
              <div>
                {t(
                  'bots.items.quickReply.fallback',
                  'The assignment chat is unavailable for this reply.'
                )}
              </div>
            )}
          </div>
          <div className="space-y-1.5">
            <label htmlFor={`${id}-message`} className="text-xs font-medium">
              {t('bots.items.quickReply.message', 'Message')}
            </label>
            <Textarea
              id={`${id}-message`}
              ref={textarea}
              aria-describedby={`${id}-recipient${error ? ` ${id}-error` : ''}`}
              value={draft}
              onChange={(event) => {
                setDraft(event.currentTarget.value)
                setNotice((current) => (current === 'failed' ? null : current))
              }}
              readOnly={pending || unconfirmed}
              rows={3}
              className="resize-none"
            />
            <div
              id={`${id}-error`}
              role="alert"
              className="text-xs text-destructive"
              hidden={!error}
            >
              {error}
            </div>
          </div>
          <div className="flex flex-wrap justify-end gap-2">
            <Button type="button" variant="ghost" size="sm" disabled={pending} onClick={close}>
              {t('bots.items.quickReply.cancel', 'Cancel')}
            </Button>
            {unconfirmed ? (
              <Button type="button" size="sm" disabled={pending} onClick={startNewReply}>
                {t('bots.items.quickReply.startNew', 'Start a new reply')}
              </Button>
            ) : !changed && lookup === 'unverified' ? (
              <Button
                type="button"
                size="sm"
                onClick={() => request.current && checkRecipient(request.current.signal)}
              >
                {t('bots.items.quickReply.checkAgain', 'Check again')}
              </Button>
            ) : (
              <Button
                type="submit"
                size="sm"
                disabled={changed || !recipient || !text || pending || duplicate}
              >
                {pending
                  ? t('bots.items.quickReply.sending', 'Sending…')
                  : t('bots.items.quickReply.send', 'Send reply')}
              </Button>
            )}
          </div>
        </form>
      </PopoverContent>
    </Popover>
  )
}
