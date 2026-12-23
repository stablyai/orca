import { splitSpokenSegments } from '../../../../src/shared/speech/read-aloud/spoken-segments'
import type { ReadAloudClip } from '../../../../src/shared/speech/read-aloud/read-aloud-params'
import { decodeCanonicalBase64Bytes } from '../../transport/encryption/base64-byte-codec'
import type { ReadAloudEngine } from './read-aloud-contract'
import { AUDIO_INTERRUPTED, type PageAudioPlayer } from './page-audio-player'

// Refusals that mean the host has no voice server now (removed, sealed elsewhere, or downgraded).
const HOST_VOICE_GONE = /\bread_aloud_(not_configured|unreadable)\b|^(forbidden|method_not_found):/

/**
 * Reads text aloud with clips the host synthesizes, one segment at a time, keeping the
 * next segment's synthesis in flight while the current one plays. When the first clip
 * fails to arrive or play, the phone's voice reads the reply instead, where the phone has one.
 */
export function createHostVoiceEngine(deps: {
  synthesize(text: string): Promise<ReadAloudClip>
  player: PageAudioPlayer
  fallback: ReadAloudEngine
  onHostVoiceLost(): void
}): ReadAloudEngine {
  // The live turn; stop() or a newer speak() replaces it, and every await checks it.
  let turn: object | null = null
  // The phone's voice is reading the live turn.
  let fellBack = false
  const stopFallback = (): void => {
    if (fellBack) {
      fellBack = false
      deps.fallback.stop()
    }
  }

  async function run(mine: object, text: string): Promise<void> {
    const live = (): boolean => turn === mine
    const request = (segment: string): Promise<ReadAloudClip> => {
      const pending = deps.synthesize(segment)
      // A stopped turn may never await this one.
      pending.catch(() => {})
      return pending
    }
    const segments = splitSpokenSegments(text)
    // Something was heard, so the phone's voice must not start the reply over.
    let heard = false
    try {
      let next = segments.length > 0 ? request(segments[0]) : null
      for (let index = 0; next && live(); index++) {
        const clip = await next
        if (!live()) {
          return
        }
        next = index + 1 < segments.length ? request(segments[index + 1]) : null
        const bytes = decodeCanonicalBase64Bytes(clip.audioBase64)
        if (!bytes) {
          throw new Error('clip_not_base64')
        }
        await deps.player.play(bytes, clip.mimeType)
        heard = true
      }
    } catch (error) {
      if (error instanceof Error && HOST_VOICE_GONE.test(error.message)) {
        deps.onHostVoiceLost()
      }
      // A call or Siri took the audio; the phone's voice must not talk over it.
      const interrupted = error instanceof Error && error.message === AUDIO_INTERRUPTED
      // A later segment failing (server down, timeout, refused playback) ends the reply quietly.
      if (!heard && !interrupted && live() && deps.fallback.available) {
        fellBack = true
        await deps.fallback.speak(text)
      }
    } finally {
      if (live()) {
        turn = null
        fellBack = false
      }
    }
  }

  return {
    available: true,
    prime: () => deps.player.unlock(),
    speak(text) {
      // Inside the tap, before any await: iOS only lets a gesture start audio.
      deps.player.unlock()
      const mine = {}
      stopFallback()
      turn = mine
      return run(mine, text)
    },
    stop() {
      turn = null
      deps.player.stop()
      stopFallback()
    }
  }
}
