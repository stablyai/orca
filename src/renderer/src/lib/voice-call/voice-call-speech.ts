type SpeechRecognitionResultLike = {
  readonly isFinal: boolean
  readonly 0: { readonly transcript: string }
}

type SpeechRecognitionEventLike = {
  readonly resultIndex: number
  readonly results: ArrayLike<SpeechRecognitionResultLike>
}

type SpeechRecognitionErrorLike = { readonly error?: string }

type SpeechRecognitionLike = {
  continuous: boolean
  interimResults: boolean
  lang: string
  onstart: (() => void) | null
  onend: (() => void) | null
  onerror: ((event: SpeechRecognitionErrorLike) => void) | null
  onresult: ((event: SpeechRecognitionEventLike) => void) | null
  start: () => void
  stop: () => void
  abort: () => void
}

type SpeechRecognitionCtor = new () => SpeechRecognitionLike

function recognitionCtor(): SpeechRecognitionCtor | null {
  if (typeof window === 'undefined') {
    return null
  }
  const scope = window as unknown as {
    SpeechRecognition?: SpeechRecognitionCtor
    webkitSpeechRecognition?: SpeechRecognitionCtor
  }
  return scope.SpeechRecognition ?? scope.webkitSpeechRecognition ?? null
}

export function isVoiceCallSpeechRecognitionSupported(): boolean {
  return recognitionCtor() !== null
}

export type VoiceCallSpeechRecognitionHandlers = {
  onPartial: (text: string) => void
  onFinal: (text: string) => void
  onError: (message: string) => void
  onEnd?: () => void
}

export type VoiceCallSpeechRecognizer = {
  stop: () => void
}

/** Starts one browser speech-recognition listen cycle; callers restart it after each final turn. */
export function startVoiceCallSpeechRecognition(
  handlers: VoiceCallSpeechRecognitionHandlers
): VoiceCallSpeechRecognizer | null {
  const Ctor = recognitionCtor()
  if (!Ctor) {
    return null
  }
  let recognition: SpeechRecognitionLike
  try {
    recognition = new Ctor()
  } catch {
    return null
  }
  recognition.continuous = false
  recognition.interimResults = true
  recognition.lang = typeof navigator === 'undefined' ? 'en-US' : navigator.language || 'en-US'
  let stopped = false
  recognition.onresult = (event) => {
    let interim = ''
    for (let index = event.resultIndex; index < event.results.length; index += 1) {
      const result = event.results[index]
      if (!result) {
        continue
      }
      const transcript = result[0]?.transcript ?? ''
      if (result.isFinal) {
        const final = transcript.trim()
        if (final) {
          handlers.onFinal(final)
        }
      } else {
        interim += transcript
      }
    }
    handlers.onPartial(interim.trim())
  }
  recognition.onerror = (event) => {
    // No speech and aborts are routine ends for a listen cycle, not microphone failures.
    if (event.error === 'no-speech' || event.error === 'aborted') {
      return
    }
    handlers.onError(event.error ?? 'Speech recognition failed.')
  }
  recognition.onend = () => {
    if (!stopped) {
      handlers.onEnd?.()
    }
  }
  try {
    recognition.start()
  } catch {
    return null
  }
  return {
    stop: () => {
      if (stopped) {
        return
      }
      stopped = true
      try {
        recognition.abort()
      } catch {
        // Already ended; nothing to abort.
      }
    }
  }
}

export function isVoiceCallSpeechSynthesisSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof window.speechSynthesis !== 'undefined' &&
    typeof SpeechSynthesisUtterance !== 'undefined'
  )
}

export type VoiceCallSpeechHandlers = {
  onStart?: () => void
  onEnd?: () => void
}

/** Speaks one reply through the OS/browser speech synthesizer; returns false when unavailable. */
export function speakVoiceCallText(text: string, handlers?: VoiceCallSpeechHandlers): boolean {
  const trimmed = text.trim()
  if (!trimmed || !isVoiceCallSpeechSynthesisSupported()) {
    return false
  }
  const utterance = new SpeechSynthesisUtterance(trimmed)
  utterance.onstart = () => handlers?.onStart?.()
  utterance.onend = () => handlers?.onEnd?.()
  utterance.onerror = () => handlers?.onEnd?.()
  window.speechSynthesis.cancel()
  window.speechSynthesis.speak(utterance)
  return true
}

export function cancelVoiceCallSpeech(): void {
  if (isVoiceCallSpeechSynthesisSupported()) {
    window.speechSynthesis.cancel()
  }
}
