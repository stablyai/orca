// `orca bot call` rings here: the bot's card with Accept and Decline until it is answered or missed.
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

function BotIncomingCallCard({
  call,
  onAnswered
}: {
  call: BotIncomingCall
  onAnswered: () => void
}): React.JSX.Element {
  const t = useTranslate()
  const answered = useRef(false)

  const answer = useCallback(
    async (outcome: BotCallOutcome) => {
      if (answered.current) {
        return
      }
      answered.current = true
      onAnswered()
      try {
        const { sessionId } = await callBotRpc<{ sessionId: string | null }>(
          LOCAL_HOST,
          'bots.call.answer',
          { callId: call.callId, outcome }
        )
        if (outcome === 'accepted' && sessionId) {
          requestNativeChatVoiceCall({
            sessionId,
            ...(call.message ? { greeting: call.message } : {})
          })
        }
      } catch {
        if (outcome === 'accepted') {
          toast.error(
            t('bots.call.openFailed', "Couldn't open {{bot}}'s chat.", { bot: call.botName })
          )
        }
      }
    },
    [call, onAnswered, t]
  )

  useEffect(() => {
    const stopRinging = startBotCallRingTone()
    const missed = window.setTimeout(() => void answer('missed'), BOT_CALL_RING_MS)
    return () => {
      stopRinging()
      window.clearTimeout(missed)
    }
  }, [answer])

  const title = t('bots.call.incoming', '{{bot}} is calling', { bot: call.botName })
  return (
    <Card
      size="notice"
      role="alertdialog"
      aria-label={title}
      className="fixed right-4 bottom-4 z-50 w-[min(340px,calc(100vw-32px))]"
    >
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

/** Desktop only: shows the latest call that rings this window. */
export function BotIncomingCallHost(): React.JSX.Element | null {
  const [call, setCall] = useState<BotIncomingCall | null>(null)

  useEffect(() => {
    const api = window.api.botCalls
    if (!api) {
      return
    }
    const offIncoming = api.onIncoming(setCall)
    const offEnded = api.onEnded((callId) =>
      setCall((current) => (current?.callId === callId ? null : current))
    )
    return () => {
      offIncoming()
      offEnded()
    }
  }, [])

  const clear = useCallback(() => setCall(null), [])

  if (!call) {
    return null
  }
  return createPortal(
    <BotIncomingCallCard key={call.callId} call={call} onAnswered={clear} />,
    document.body
  )
}
