import { useSyncExternalStore } from 'react'

const VOICES_WAIT_MS = 1500

type VoicesSnapshot = {
  voices: readonly SpeechSynthesisVoice[]
  /** False until the engine has reported its voices, so an empty list isn't read as "none installed". */
  known: boolean
}

const EMPTY: VoicesSnapshot = { voices: [], known: false }
let snapshot: VoicesSnapshot = EMPTY

function synthesis(): SpeechSynthesis | null {
  return typeof window !== 'undefined' && 'speechSynthesis' in window
    ? window.speechSynthesis
    : null
}

function readSnapshot(synth: SpeechSynthesis): VoicesSnapshot {
  const voices = synth.getVoices()
  if (voices.length === 0 && !snapshot.known) {
    return EMPTY
  }
  const unchanged =
    snapshot.voices.length === voices.length &&
    snapshot.voices.every((voice, index) => voice.voiceURI === voices[index]?.voiceURI)
  if (!unchanged || !snapshot.known) {
    snapshot = { voices, known: true }
  }
  return snapshot
}

/** After the wait an empty list means none installed; voices that load later still replace it. */
function finishDiscovery(synth: SpeechSynthesis): void {
  if (!snapshot.known) {
    snapshot = { voices: synth.getVoices(), known: true }
  }
}

/** Resolves with the installed voices once the engine lists them, or with what it has after a short wait. */
export function waitForSpeechSynthesisVoices(): Promise<readonly SpeechSynthesisVoice[]> {
  const synth = synthesis()
  if (!synth) {
    return Promise.resolve([])
  }
  const voices = synth.getVoices()
  if (voices.length > 0) {
    return Promise.resolve(voices)
  }
  return new Promise((resolve) => {
    const done = (): void => {
      window.clearTimeout(timer)
      synth.removeEventListener('voiceschanged', done)
      resolve(synth.getVoices())
    }
    const timer = window.setTimeout(done, VOICES_WAIT_MS)
    synth.addEventListener('voiceschanged', done)
  })
}

function subscribe(listener: () => void): () => void {
  const synth = synthesis()
  if (!synth) {
    return () => {}
  }
  // Some engines never fire voiceschanged when the list is ready at startup; a delayed read covers that.
  const timer = window.setTimeout(() => {
    finishDiscovery(synth)
    listener()
  }, VOICES_WAIT_MS)
  synth.addEventListener('voiceschanged', listener)
  return () => {
    window.clearTimeout(timer)
    synth.removeEventListener('voiceschanged', listener)
  }
}

function getSnapshot(): VoicesSnapshot {
  const synth = synthesis()
  return synth ? readSnapshot(synth) : EMPTY
}

/** The system voices speechSynthesis offers, updated when voices are installed or removed. */
export function useSpeechSynthesisVoices(): VoicesSnapshot {
  return useSyncExternalStore(subscribe, getSnapshot, () => EMPTY)
}
