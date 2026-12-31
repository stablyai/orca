import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Pause, Play, Square, Volume2 } from 'lucide-react'
import { cn } from '@/lib/class-names'
import { useTranslate } from '@/i18n/use-translate'
import {
  detectSpeechLanguage,
  pickVoiceForLanguage,
  prepareReadAloudText,
  type SpeechLanguage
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
    window.speechSynthesis !== undefined &&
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
  const [voices, setVoices] = useState<SpeechSynthesisVoice[]>([])
  const [prepared, setPrepared] = useState<{ text: string; language: SpeechLanguage } | null>(null)
  const utteranceRef = useRef<SpeechSynthesisUtterance | null>(null)
  // Only on-device voices are used, so text never leaves the machine through a remote voice.
  const voice = useMemo(
    () => (prepared ? pickVoiceForLanguage(voices, prepared.language) : undefined),
    [voices, prepared]
  )

  // Markdown cleanup is deferred out of render: most replies are never read aloud, so mounting
  // chat history must not pay for speech preparation synchronously.
  useEffect(() => {
    if (!speechSynthesisSupported()) {
      setPrepared(null)
      return
    }
    const speechText = prepareReadAloudText(text)
    setPrepared(
      speechText ? { text: speechText, language: detectSpeechLanguage(speechText) } : null
    )
  }, [text])

  useEffect(() => {
    if (!speechSynthesisSupported()) {
      return
    }
    const synth = window.speechSynthesis
    const update = (): void => setVoices(synth.getVoices())
    update()
    synth.addEventListener('voiceschanged', update)
    return () => synth.removeEventListener('voiceschanged', update)
  }, [])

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
    if (!prepared) {
      return
    }
    // Re-read the voice list at click time: voices can finish loading after the first render.
    const current = window.speechSynthesis.getVoices()
    const selected = pickVoiceForLanguage(current, prepared.language)
    if (!selected) {
      setVoices(current)
      return
    }
    stopActiveReadAloud()
    // cancel() keeps the shared synthesizer paused, so clear that before speaking a new reply.
    window.speechSynthesis.resume()
    const utterance = new SpeechSynthesisUtterance(prepared.text)
    utterance.lang = prepared.language
    utterance.voice = selected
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
  }, [prepared, reset])

  // Leaving the transcript (row unmounts, chat switches, pane hides) must not leave a voice talking.
  // Retained panes keep component state across hide/show, so setup resets to idle after a reconnect.
  useEffect(() => {
    setState('idle')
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

  if (!speechSynthesisSupported() || !prepared) {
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

  const unavailableLabel = t(
    'components.native-chat.readAloud.unavailable',
    'Read aloud unavailable: no local voice for this language'
  )
  const label =
    state === 'idle'
      ? t('components.native-chat.readAloud.action', 'Read aloud')
      : state === 'speaking'
        ? t('components.native-chat.readAloud.pause', 'Pause reading')
        : t('components.native-chat.readAloud.resume', 'Resume reading')
  const stopLabel = t('components.native-chat.readAloud.stop', 'Stop reading')
  const buttonClassName =
    'flex size-6 shrink-0 items-center justify-center rounded-md text-chat-foreground-faint transition-colors hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

  // Keep Pause/Stop usable if the voice list changes while a reply is already being spoken.
  if (!voice && state === 'idle') {
    return (
      <button
        type="button"
        disabled
        aria-label={unavailableLabel}
        title={unavailableLabel}
        className={cn(buttonClassName, 'cursor-not-allowed opacity-50', className)}
      >
        <Volume2 className="size-3.5" />
      </button>
    )
  }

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
