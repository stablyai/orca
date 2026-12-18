// `orca bot call` rings here: each ringing bot's card with Accept and Decline until it is answered
// or missed. Accepting starts the call in the window that shows the bot's chat (bots:startCall).
import { useCallback, useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Phone, PhoneOff } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Card } from '@/components/ui/card'
import { useTranslate } from '@/i18n/use-translate'
import { callBotRpc } from '@/lib/bot-hosts'
import { CarriedBotAvatar } from '../BotAvatar'
import { requestNativeChatVoiceCall } from '../../native-chat/voice-call/native-chat-voice-call-events'
import { startBotCallRingTone } from './bot-call-ring-tone'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../../shared/execution-host/execution-host'
import {
  BOT_CALL_RING_MS,
  type BotCallOutcome,
  type BotIncomingCall
} from '../../../../../shared/bots/bot-voice-call'

const LOCAL_HOST = { hostId: LOCAL_EXECUTION_HOST_ID } as const

/** A call as this window rang it: it is missed at `deadline`, whatever happens meanwhile. */
type RingingCall = BotIncomingCall & { deadline: number }

function BotIncomingCallCard({
  call,
  onAnswered
}: {
  call: RingingCall
  onAnswered: (callId: string) => void
}): React.JSX.Element {
  const t = useTranslate()
  const answered = useRef(false)

  const answer = useCallback(
    async (outcome: BotCallOutcome) => {
      if (answered.current) {
        return
      }
      answered.current = true
      onAnswered(call.callId)
      try {
        await callBotRpc(LOCAL_HOST, 'bots.call.answer', { callId: call.callId, outcome })
      } catch {
        if (outcome === 'accepted') {
          toast.error(
            t('bots.call.openFailed', "Couldn't open {{bot}}'s chat.", { bot: call.botName })
          )
        }
      }
    },
    [call.callId, call.botName, onAnswered, t]
  )
  const answerRef = useRef(answer)
  useEffect(() => {
    answerRef.current = answer
  }, [answer])

  // Bound to the call and its deadline only: a new `t` (the language changed) must not restart it.
  useEffect(() => {
    const missed = window.setTimeout(
      () => void answerRef.current('missed'),
      Math.max(0, call.deadline - Date.now())
    )
    return () => window.clearTimeout(missed)
  }, [call.callId, call.deadline])

  const title = t('bots.call.incoming', '{{bot}} is calling', { bot: call.botName })
  return (
    <Card size="notice" role="alertdialog" aria-label={title}>
      <div className="flex flex-col gap-3 px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <CarriedBotAvatar name={call.botName} avatar={call.botAvatar} className="size-9" />
          <div className="flex min-w-0 flex-1 flex-col">
            <span className="truncate text-sm font-medium">{title}</span>
            {call.message && (
              <span className="line-clamp-2 text-xs text-muted-foreground">{call.message}</span>
            )}
          </div>
        </div>
        <div className="flex justify-end gap-2">
          <Button variant="ghost" size="sm" onClick={() => void answer('declined')}>
            <PhoneOff />
            {t('bots.call.decline', 'Decline')}
          </Button>
          <Button size="sm" onClick={() => void answer('accepted')}>
            <Phone />
            {t('bots.call.accept', 'Accept')}
          </Button>
        </div>
      </div>
    </Card>
  )
}

/** Desktop only: every call ringing this window, oldest first, until each is answered or missed. */
export function BotIncomingCallHost(): React.JSX.Element | null {
  const [calls, setCalls] = useState<readonly RingingCall[]>([])

  useEffect(() => {
    const api = window.api.botCalls
    if (!api) {
      return
    }
    const offIncoming = api.onIncoming((call) =>
      setCalls((current) =>
        current.some((entry) => entry.callId === call.callId)
          ? current
          : [...current, { ...call, deadline: Date.now() + BOT_CALL_RING_MS }]
      )
    )
    const offEnded = api.onEnded((callId) =>
      setCalls((current) => current.filter((entry) => entry.callId !== callId))
    )
    const offStart = api.onStart(requestNativeChatVoiceCall)
    return () => {
      offIncoming()
      offEnded()
      offStart()
    }
  }, [])

  const ringing = calls.length > 0
  useEffect(() => (ringing ? startBotCallRingTone() : undefined), [ringing])

  const clear = useCallback(
    (callId: string) => setCalls((current) => current.filter((entry) => entry.callId !== callId)),
    []
  )

  if (!ringing) {
    return null
  }
  return createPortal(
    <div className="fixed right-4 bottom-4 z-50 flex w-[min(340px,calc(100vw-32px))] flex-col gap-2">
      {calls.map((call) => (
        <BotIncomingCallCard key={call.callId} call={call} onAnswered={clear} />
      ))}
    </div>,
    document.body
  )
}
