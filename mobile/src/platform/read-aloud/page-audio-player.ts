/** play()'s error message when a call, Siri or unplugged headphones paused the clip. */
export const AUDIO_INTERRUPTED = 'audio_interrupted'

// A clip that hasn't started playing by now isn't going to.
const START_TIMEOUT_MS = 8000

/** One audio element for the page: unlocked inside a tap, then reused for every clip. */
export type PageAudioPlayer = {
  /** Call synchronously inside the tap: plays a short silence so later clips may start without one. */
  unlock(): void
  /** Resolves when the clip ends or stop() is called; rejects if playback is refused, fails to decode or is interrupted. */
  play(bytes: Uint8Array, mimeType: string): Promise<void>
  stop(): void
}

// Four silent MPEG-1 Layer III frames (192 kbps, 48 kHz, zeroed side info): about 0.1 s.
const SILENT_FRAME_BYTES = 576
const SILENT_FRAMES = 4

function silentMp3(): Uint8Array<ArrayBuffer> {
  const bytes = new Uint8Array(SILENT_FRAME_BYTES * SILENT_FRAMES)
  for (let frame = 0; frame < SILENT_FRAMES; frame++) {
    bytes.set([0xff, 0xfb, 0xb4, 0x00], frame * SILENT_FRAME_BYTES)
  }
  return bytes
}

export function createPageAudioPlayer(doc: Document = document): PageAudioPlayer {
  let element: HTMLAudioElement | null = null
  let url: string | null = null
  let finish: (() => void) | null = null

  const audio = (): HTMLAudioElement => {
    element ??= doc.createElement('audio')
    return element
  }
  const release = (): void => {
    if (url) {
      URL.revokeObjectURL(url)
      url = null
    }
  }
  const setSource = (bytes: Uint8Array, mimeType: string): HTMLAudioElement => {
    const el = audio()
    release()
    // Copy into a fresh ArrayBuffer-backed view: Blob takes no SharedArrayBuffer views.
    url = URL.createObjectURL(new Blob([new Uint8Array(bytes)], { type: mimeType }))
    el.src = url
    return el
  }
  const settlePending = (): void => {
    const pending = finish
    finish = null
    pending?.()
  }

  return {
    unlock() {
      settlePending()
      void setSource(silentMp3(), 'audio/mpeg')
        .play()
        .catch(() => {})
    },
    play(bytes, mimeType) {
      settlePending()
      const el = setSource(bytes, mimeType)
      return new Promise<void>((resolve, reject) => {
        const stuck = setTimeout(() => failed(), START_TIMEOUT_MS)
        const settle = (outcome: () => void): void => {
          clearTimeout(stuck)
          el.removeEventListener('ended', done)
          el.removeEventListener('error', failed)
          el.removeEventListener('pause', paused)
          if (finish === done) {
            finish = null
          }
          release()
          outcome()
        }
        const done = (): void => settle(resolve)
        // A clip the phone cannot decode ends the reply rather than skipping on in silence.
        const failed = (): void => settle(() => reject(new Error('audio_decode_failed')))
        // iOS pauses the element itself for a call, Siri or AirPods coming out; nothing else would
        // settle the clip, leaving the button on Stop. The pause just before 'ended' is not one.
        const paused = (): void => {
          if (el.paused && !el.ended) {
            settle(() => reject(new Error(AUDIO_INTERRUPTED)))
          }
        }
        finish = done
        el.addEventListener('ended', done)
        el.addEventListener('error', failed)
        el.addEventListener('pause', paused)
        el.play().then(
          () => clearTimeout(stuck),
          (error: unknown) => {
            // Only the clip still waiting may report a refusal; a stopped or replaced one already resolved.
            if (finish === done) {
              settle(() => reject(error))
            }
          }
        )
      })
    },
    stop() {
      element?.pause()
      settlePending()
      release()
    }
  }
}
