import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pause, Play, Square, Volume2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  detectSpeechLanguage,
  pickVoiceForLanguage,
  prepareReadAloudText
} from './native-chat-read-aloud'

type ReadAloudState = 'idle' | 'speaking' | 'paused'

// One reply reads at a time: starting another stops the previous button and resets its state.
let activeReadAloud: { utterance: SpeechSynthesisUtterance; reset: () => void } | null = null

function stopActiveReadAloud(): void {
  const active = activeReadAloud
  activeReadAloud = null
  if (!active) {
    return
  }
  active.utterance.onend = null
  active.utterance.onerror = null
  window.speechSynthesis.cancel()
  active.reset()
}

function speechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.speechSynthesis !== 'undefined' &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  )
}

/** Speak an assistant reply with the system voices: play/pause/resume on one button, plus Stop while active. */
export function NativeChatReadAloudButton({
  text,
  className
}: {
  text: string
  className?: string
}): React.JSX.Element | null {
  const t = useTranslate()
  const [state, setState] = useState<ReadAloudState>('idle')
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null)
  const speechText = useMemo(() => prepareReadAloudText(text), [text])

  const reset = useCallback(() => setState('idle'), [])

  const stop = useCallback(() => {
    const utterance = utteranceRef.current
    utteranceRef.current = null
    if (utterance && activeReadAloud?.utterance === utterance) {
      activeReadAloud = null
      utterance.onend = null
      utterance.onerror = null
      window.speechSynthesis.cancel()
    }
    setState('idle')
  }, [])

  const play = useCallback(() => {
    if (!speechText) {
      return
    }
    stopActiveReadAloud()
    const utterance = new SpeechSynthesisUtterance(speechText)
    const language = detectSpeechLanguage(speechText)
    utterance.lang = language
    const voice = pickVoiceForLanguage(window.speechSynthesis.getVoices(), language)
    if (voice) {
      utterance.voice = voice
    }
    const finish = (): void => {
      if (activeReadAloud?.utterance === utterance) {
        activeReadAloud = null
      }
      if (utteranceRef.current === utterance) {
        utteranceRef.current = null
        setState('idle')
      }
    }
    utterance.onend = finish
    utterance.onerror = finish
    utteranceRef.current = utterance
    activeReadAloud = { utterance, reset }
    setState('speaking')
    window.speechSynthesis.speak(utterance)
  }, [speechText, reset])

  // Leaving the transcript (row unmounts, chat switches) must not leave a voice talking.
  useEffect(() => {
    return () => {
      const utterance = utteranceRef.current
      utteranceRef.current = null
      if (utterance && activeReadAloud?.utterance === utterance) {
        activeReadAloud = null
        utterance.onend = null
        utterance.onerror = null
        window.speechSynthesis.cancel()
      }
    }
  }, [])

  if (!speechSynthesisSupported() || !speechText) {
    return null
  }

  const toggle = (): void => {
    if (state === 'idle') {
      play()
    } else if (state === 'speaking') {
      window.speechSynthesis.pause()
      setState('paused')
    } else {
      window.speechSynthesis.resume()
      setState('speaking')
    }
  }

  const label =
    state === 'idle'
      ? t('components.native-chat.readAloud.action', 'Read aloud')
      : state === 'speaking'
        ? t('components.native-chat.readAloud.pause', 'Pause reading')
        : t('components.native-chat.readAloud.resume', 'Resume reading')
  const stopLabel = t('components.native-chat.readAloud.stop', 'Stop reading')
  const buttonClassName =
    'flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

  return (
    <>
      <button
        type="button"
        onClick={toggle}
        aria-label={label}
        title={label}
        className={cn(buttonClassName, state !== 'idle' && 'text-accent-foreground', className)}
      >
        {state === 'speaking' ? (
          <Pause className="size-3.5" />
        ) : state === 'paused' ? (
          <Play className="size-3.5" />
        ) : (
          <Volume2 className="size-3.5" />
        )}
      </button>
      {state !== 'idle' ? (
        <button
          type="button"
          onClick={stop}
          aria-label={stopLabel}
          title={stopLabel}
          className={cn(buttonClassName, className)}
        >
          <Square className="size-3.5" />
        </button>
      ) : null}
    </>
  )
}
