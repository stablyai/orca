import { useCallback, useRef, useState } from 'react'
import { useAppStore } from '@/store'
import { useAudioCapture } from '@/components/dictation/use-audio-capture'
import { createDictationStoppedSessions } from '@/components/dictation/dictation-stopped-sessions'
import { useDictationSpeechEvents } from '@/components/dictation/use-dictation-speech-events'
import { appendDictationText } from '../../../../../shared/speech/dictation/dictation-transcript-spacing'
import { voiceCallTurnEnded } from './voice-call-turn'
import { waitUntil } from './voice-call-wait'

/** One caller turn at a time: opens the mic, transcribes until the caller pauses, then closes it. */
export function useVoiceCallListener(callId: string, onSpeechError: (error: string) => void) {
  const capture = useAudioCapture()
  const { start: startCapture, stop: stopCapture, finish: finishCapture } = capture
  const { flushBufferedAudio, getLastSpeechAt } = capture
  const [stoppedSessions] = useState(createDictationStoppedSessions)
  const sttSessionRef = useRef<string | null>(null)
  const turnCountRef = useRef(0)
  const heardRef = useRef('')
  const [heard, setHeard] = useState('')

  useDictationSpeechEvents({
    currentSessionId: () => sttSessionRef.current,
    onLiveText: ({ committed, tentative }) => {
      heardRef.current = appendDictationText(committed, tentative.trim())
      setHeard(heardRef.current)
    },
    onFinal: () => undefined,
    onStopped: (sessionId) => stoppedSessions.record(sessionId),
    onError: (_sessionId, error) => onSpeechError(error)
  })

  /** Closes the mic now and drops whatever the engine had not returned yet. */
  const release = useCallback(() => {
    stopCapture()
    const sttSession = sttSessionRef.current
    sttSessionRef.current = null
    if (sttSession) {
      void stoppedSessions.cancel(sttSession)
    }
  }, [stopCapture, stoppedSessions])

  /** The caller's words, or '' when the turn was cut short (`interrupted`) or nothing was heard. */
  const listen = useCallback(
    async (signal: AbortSignal, interrupted: () => boolean, onLive: () => void) => {
      const voice = useAppStore.getState().settings?.voice
      if (!voice?.sttModel) {
        throw new Error('Unknown model')
      }
      turnCountRef.current += 1
      const sttSession = `voice-call:${callId}:${turnCountRef.current}`
      sttSessionRef.current = sttSession
      heardRef.current = ''
      setHeard('')
      const listenStartedAt = performance.now()
      let speechStartedAt: number | null = null
      try {
        await startCapture({
          bufferAudio: true,
          sessionId: sttSession,
          microphoneDeviceId: voice.microphoneDeviceId ?? null,
          microphoneDeviceLabel: voice.microphoneDeviceLabel ?? null
        })
        signal.throwIfAborted()
        await window.api.speech.startDictation(voice.sttModel, undefined, sttSession)
        signal.throwIfAborted()
        await flushBufferedAudio()
        onLive()
        await waitUntil(() => {
          const lastSpeechAt = getLastSpeechAt()
          if (speechStartedAt === null && lastSpeechAt > listenStartedAt) {
            speechStartedAt = lastSpeechAt
          }
          return (
            interrupted() ||
            voiceCallTurnEnded({ speechStartedAt, lastSpeechAt, now: performance.now() })
          )
        }, signal)
      } catch (error) {
        // A hang-up and redial can start a newer turn meanwhile: its mic and session stay open.
        if (sttSessionRef.current === sttSession || sttSessionRef.current === null) {
          release()
        } else {
          void stoppedSessions.cancel(sttSession)
        }
        throw error
      }
      if (interrupted()) {
        release()
        return ''
      }
      await finishCapture()
      await stoppedSessions.finish(sttSession)
      signal.throwIfAborted()
      sttSessionRef.current = null
      return heardRef.current.trim()
    },
    [
      callId,
      startCapture,
      flushBufferedAudio,
      getLastSpeechAt,
      finishCapture,
      stoppedSessions,
      release
    ]
  )

  return { listen, release, heard }
}
