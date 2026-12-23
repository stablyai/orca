import { useCallback, useEffect, useRef, useState } from 'react'
import {
  Mic,
  MicOff,
  Phone,
  PhoneIncoming,
  PhoneOff,
  Send,
  Volume2,
  VolumeX
} from 'lucide-react'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  formatVoiceCallDuration,
  type VoiceCallRecord
} from '../../../../shared/voice-call/voice-call-types'
import { answerVoiceCall, endVoiceCall } from '@/lib/voice-call/voice-call-client'
import {
  voiceCallSessionActions,
  useVoiceCallSession
} from '@/lib/voice-call/voice-call-session'
import { sendVoiceCallTurn } from '@/lib/voice-call/voice-call-turn'
import {
  cancelVoiceCallSpeech,
  isVoiceCallSpeechRecognitionSupported,
  speakVoiceCallText,
  startVoiceCallSpeechRecognition
} from '@/lib/voice-call/voice-call-speech'

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error)
}

/** Root overlay hosting incoming-call ringing and the active call dock for this window. */
export function VoiceCallController(): React.JSX.Element | null {
  const t = useTranslate()
  const session = useVoiceCallSession()
  const call = session.call
  const phase = session.phase
  const [muted, setMuted] = useState(false)
  const [listening, setListening] = useState(true)
  const [listenCycle, setListenCycle] = useState(0)
  const [listenFailed, setListenFailed] = useState(false)
  const [busy, setBusy] = useState(false)
  const [speaking, setSpeaking] = useState(false)
  const [interim, setInterim] = useState('')
  const [draft, setDraft] = useState('')
  const [error, setError] = useState<string | null>(null)
  const [elapsedMs, setElapsedMs] = useState(0)
  const callRef = useRef<VoiceCallRecord | null>(call)
  const mutedRef = useRef(muted)
  const listenFailedRef = useRef(false)
  const sttSupported = isVoiceCallSpeechRecognitionSupported()
  const active = phase === 'active' && call !== null

  useEffect(() => {
    callRef.current = call
  }, [call])

  useEffect(() => {
    mutedRef.current = muted
    if (muted) {
      cancelVoiceCallSpeech()
      setSpeaking(false)
    }
  }, [muted])

  useEffect(() => {
    const unsubscribe = window.api.voiceCall.onEvent((event) => {
      voiceCallSessionActions.applyEvent(event)
    })
    return unsubscribe
  }, [])

  // A new call gets clean controls and stops any leftover speech from the previous one.
  useEffect(() => {
    setMuted(false)
    setListening(true)
    setListenFailed(false)
    listenFailedRef.current = false
    setInterim('')
    setDraft('')
    setError(null)
    setBusy(false)
    setSpeaking(false)
    cancelVoiceCallSpeech()
  }, [call?.callId])

  useEffect(() => {
    if (!active || !call) {
      return
    }
    const startedAt = call.answeredAt ?? call.createdAt
    const tick = (): void => setElapsedMs(Math.max(0, Date.now() - startedAt))
    tick()
    const interval = window.setInterval(tick, 500)
    return () => window.clearInterval(interval)
  }, [active, call])

  const speakReply = useCallback((text: string): void => {
    if (mutedRef.current) {
      setSpeaking(false)
      return
    }
    const started = speakVoiceCallText(text, {
      onStart: () => setSpeaking(true),
      onEnd: () => setSpeaking(false)
    })
    if (!started) {
      setSpeaking(false)
    }
  }, [])

  const dispatchTurn = useCallback(
    async (rawText: string): Promise<void> => {
      const activeCall = callRef.current
      const text = rawText.trim()
      if (!activeCall || !text) {
        return
      }
      setError(null)
      setInterim('')
      cancelVoiceCallSpeech()
      setSpeaking(false)
      voiceCallSessionActions.appendTranscript('user', text)
      const sessionId = activeCall.target?.sessionId
      if (!sessionId) {
        voiceCallSessionActions.appendTranscript(
          'system',
          t(
            'components.voiceCall.unlinked',
            'This call is not linked to a chat, so the message was not sent.'
          )
        )
        return
      }
      setBusy(true)
      try {
        const result = await sendVoiceCallTurn(sessionId, text)
        if (callRef.current?.callId !== activeCall.callId) {
          return
        }
        if (result.status === 'refused') {
          setError(result.message)
          voiceCallSessionActions.appendTranscript('system', result.message)
          return
        }
        if (result.status === 'timed_out') {
          voiceCallSessionActions.appendTranscript(
            'system',
            t(
              'components.voiceCall.stillRunning',
              'The reply is still running in the chat.'
            )
          )
          return
        }
        if (result.reply) {
          voiceCallSessionActions.appendTranscript('assistant', result.reply)
          speakReply(result.reply)
        }
      } catch (turnError) {
        if (callRef.current?.callId !== activeCall.callId) {
          return
        }
        const message = errorMessage(turnError)
        setError(message)
        voiceCallSessionActions.appendTranscript('system', message)
      } finally {
        if (callRef.current?.callId === activeCall.callId) {
          setBusy(false)
        }
      }
    },
    [speakReply, t]
  )

  useEffect(() => {
    if (!active || muted || !listening || busy || speaking || listenFailed || !sttSupported) {
      return
    }
    const recognizer = startVoiceCallSpeechRecognition({
      onPartial: (text) => setInterim(text),
      onFinal: (text) => {
        setInterim('')
        void dispatchTurn(text)
      },
      onError: (message) => {
        listenFailedRef.current = true
        setListenFailed(true)
        setError(message)
      },
      onEnd: () => {
        setInterim('')
        // A failed engine must not spin: wait for a click to retry.
        if (callRef.current && !listenFailedRef.current) {
          setListenCycle((cycle) => cycle + 1)
        }
      }
    })
    return () => recognizer?.stop()
  }, [
    active,
    muted,
    listening,
    busy,
    speaking,
    listenFailed,
    sttSupported,
    dispatchTurn,
    listenCycle
  ])

  const toggleListening = (): void => {
    if (speaking) {
      cancelVoiceCallSpeech()
      setSpeaking(false)
    }
    listenFailedRef.current = false
    setListenFailed(false)
    setError(null)
    setListening((value) => !value)
  }

  const acceptCall = async (): Promise<void> => {
    const ringing = callRef.current
    if (!ringing) {
      return
    }
    setError(null)
    try {
      const result = await answerVoiceCall(ringing.callId, 'accept')
      if (!result.call) {
        setError(t('components.voiceCall.noLongerRinging', 'This call is no longer ringing.'))
        return
      }
      voiceCallSessionActions.openCall(result.call)
      if (result.call.message) {
        voiceCallSessionActions.appendTranscript('assistant', result.call.message)
        speakReply(result.call.message)
      }
    } catch (acceptError) {
      setError(errorMessage(acceptError))
    }
  }

  const declineCall = async (): Promise<void> => {
    const ringing = callRef.current
    if (!ringing) {
      return
    }
    try {
      await answerVoiceCall(ringing.callId, 'decline')
    } catch {
      // The local dismiss still closes the ringing card; the host call times out on its own.
    }
    cancelVoiceCallSpeech()
    voiceCallSessionActions.endCall()
  }

  const hangUp = async (): Promise<void> => {
    const activeCall = callRef.current
    cancelVoiceCallSpeech()
    setSpeaking(false)
    if (activeCall) {
      await endVoiceCall(activeCall.callId, 'hangup').catch(() => undefined)
    }
    voiceCallSessionActions.endCall()
  }

  if (!call || phase === 'idle') {
    return null
  }

  if (phase === 'incoming' || call.status === 'ringing') {
    return (
      <div
        role="dialog"
        aria-label={t('components.voiceCall.incoming', 'Incoming voice call')}
        className="pointer-events-auto fixed right-4 bottom-4 z-50 w-[min(22rem,calc(100vw-2rem))] rounded-xl border border-border bg-card p-4 text-card-foreground shadow-floating"
      >
        <div className="flex items-start gap-3">
          <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground">
            <PhoneIncoming className="size-4" />
          </span>
          <div className="min-w-0 flex-1">
            <p className="text-2xs font-semibold tracking-wider text-muted-foreground uppercase">
              {t('components.voiceCall.incomingLabel', 'Incoming call')}
            </p>
            <p className="truncate text-sm font-medium">{call.from}</p>
            {call.title ? (
              <p className="truncate text-xs text-muted-foreground">{call.title}</p>
            ) : null}
            {call.message ? (
              <p className="mt-2 text-xs text-muted-foreground">{call.message}</p>
            ) : null}
          </div>
        </div>
        {error ? (
          <p role="alert" className="mt-2 text-xs text-destructive">
            {error}
          </p>
        ) : null}
        <div className="mt-3 flex justify-end gap-2">
          <Button type="button" variant="ghost" size="sm" onClick={() => void declineCall()}>
            {t('components.voiceCall.decline', 'Decline')}
          </Button>
          <Button type="button" size="sm" onClick={() => void acceptCall()}>
            <Phone className="size-3.5" />
            {t('components.voiceCall.accept', 'Accept')}
          </Button>
        </div>
      </div>
    )
  }

  const submitDraft = (event: React.FormEvent<HTMLFormElement>): void => {
    event.preventDefault()
    const text = draft.trim()
    if (!text || busy) {
      return
    }
    setDraft('')
    void dispatchTurn(text)
  }

  return (
    <div
      role="dialog"
      aria-label={t('components.voiceCall.active', 'Voice call')}
      className="pointer-events-auto fixed right-4 bottom-4 z-50 flex max-h-[min(36rem,calc(100vh-2rem))] w-[min(24rem,calc(100vw-2rem))] flex-col rounded-xl border border-border bg-card text-card-foreground shadow-floating"
    >
      <div className="flex items-center gap-2 border-b border-border px-3 py-2">
        <span className="flex size-7 shrink-0 items-center justify-center rounded-full bg-accent text-accent-foreground">
          <Phone className="size-3.5" />
        </span>
        <div className="min-w-0 flex-1">
          <p className="truncate text-sm font-medium">{call.title || call.from}</p>
          <p className="truncate text-2xs text-muted-foreground">
            {call.target?.label ?? call.from}
          </p>
        </div>
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">
          {formatVoiceCallDuration(elapsedMs)}
        </span>
      </div>
      <div className="scrollbar-sleek min-h-16 flex-1 space-y-1.5 overflow-y-auto px-3 py-2">
        {session.transcript.length === 0 ? (
          <p className="text-xs text-muted-foreground">
            {t(
              'components.voiceCall.hint',
              'Speak or type below. Voice turns appear in the linked chat.'
            )}
          </p>
        ) : (
          session.transcript.map((entry) => (
            <p
              key={entry.id}
              className={cn(
                'text-xs whitespace-pre-wrap',
                entry.role === 'user'
                  ? 'text-foreground'
                  : entry.role === 'assistant'
                    ? 'text-muted-foreground'
                    : 'text-destructive'
              )}
            >
              {entry.role !== 'system' ? (
                <span className="font-medium">
                  {entry.role === 'user' ? t('components.voiceCall.you', 'You') : call.from}:{' '}
                </span>
              ) : null}
              {entry.text}
            </p>
          ))
        )}
        {interim ? <p className="text-xs text-muted-foreground italic">{interim}</p> : null}
        {busy ? (
          <p className="text-2xs text-muted-foreground">
            {t('components.voiceCall.waiting', 'Waiting for the agent…')}
          </p>
        ) : null}
        {speaking ? (
          <p className="text-2xs text-muted-foreground">
            {t('components.voiceCall.speaking', 'Speaking…')}
          </p>
        ) : null}
        {error ? (
          <p role="alert" className="text-xs text-destructive">
            {error}
          </p>
        ) : null}
      </div>
      <form
        className="flex items-center gap-1.5 border-t border-border px-2 py-2"
        onSubmit={submitDraft}
      >
        <Button
          type="button"
          variant={muted ? 'secondary' : 'ghost'}
          size="icon-xs"
          aria-label={
            muted
              ? t('components.voiceCall.unmute', 'Unmute voice')
              : t('components.voiceCall.mute', 'Mute voice')
          }
          aria-pressed={muted}
          onClick={() => setMuted((value) => !value)}
        >
          {muted ? <VolumeX className="size-3.5" /> : <Volume2 className="size-3.5" />}
        </Button>
        {sttSupported ? (
          <Button
            type="button"
            variant={listening ? 'secondary' : 'ghost'}
            size="icon-xs"
            aria-label={
              listening
                ? t('components.voiceCall.micOff', 'Stop listening')
                : t('components.voiceCall.micOn', 'Start listening')
            }
            aria-pressed={listening}
            onClick={toggleListening}
          >
            {listening ? <Mic className="size-3.5" /> : <MicOff className="size-3.5" />}
          </Button>
        ) : null}
        <Input
          value={draft}
          onChange={(event) => setDraft(event.target.value)}
          density="compact"
          className="min-w-0 flex-1"
          placeholder={t('components.voiceCall.typeMessage', 'Type a message…')}
          aria-label={t('components.voiceCall.message', 'Message')}
        />
        <Button
          type="submit"
          variant="ghost"
          size="icon-xs"
          disabled={!draft.trim() || busy}
          aria-label={t('components.voiceCall.send', 'Send message')}
        >
          <Send className="size-3.5" />
        </Button>
        <Button
          type="button"
          variant="destructive"
          size="icon-xs"
          aria-label={t('components.voiceCall.hangUp', 'Hang up')}
          onClick={() => void hangUp()}
        >
          <PhoneOff className="size-3.5" />
        </Button>
      </form>
    </div>
  )
}
