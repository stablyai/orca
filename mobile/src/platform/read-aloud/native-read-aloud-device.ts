import * as Speech from 'expo-speech'
import { Platform } from 'react-native'

// Android refuses an utterance past maxSpeechInputLength, so long text is queued as pieces cut at a line or word break.
export function readAloudPieces(text: string, max: number): string[] {
  const pieces: string[] = []
  let rest = text.trim()
  while (rest.length > max) {
    const lineBreak = rest.lastIndexOf('\n', max)
    const wordBreak = rest.lastIndexOf(' ', max)
    const cut = lineBreak > 0 ? lineBreak : wordBreak > 0 ? wordBreak : hardCut(rest, max)
    pieces.push(rest.slice(0, cut))
    rest = rest.slice(cut).trim()
  }
  return rest ? [...pieces, rest] : pieces
}

// Never between the halves of a surrogate pair.
function hardCut(text: string, max: number): number {
  const last = text.charCodeAt(max - 1)
  return max > 1 && last >= 0xd800 && last <= 0xdbff ? max - 1 : max
}

// Every speak and stop takes the next number; a speak still waiting for the engine checks it is the latest.
let generation = 0

// expo-speech on Android queues what is spoken before its engine starts, and stop() leaves that queue
// to play. Listing voices answers once the engine has started (or failed to).
async function engineStarted(): Promise<void> {
  if (Platform.OS === 'android') {
    await Speech.getAvailableVoicesAsync().catch(() => {})
  }
}

export async function speakOnDevice(text: string): Promise<void> {
  const mine = ++generation
  await engineStarted()
  if (mine !== generation) {
    return
  }
  const pieces = readAloudPieces(text, Speech.maxSpeechInputLength)
  if (pieces.length > 0) {
    await speakPieces(pieces, mine)
  }
}

// A voice that hasn't started by now isn't going to.
const START_TIMEOUT_MS = 8000
// Once started, how often to check that the voice is still going; only a silent engine ends it.
const ALIVE_CHECK_MS = 1000

/** Rejects when the voice fails or never starts, so the caller can say nothing was spoken. */
function speakPieces(pieces: string[], mine: number): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let done = false
    let quiet = 0
    let alive: ReturnType<typeof setInterval> | undefined
    const settle = (failure?: Error): void => {
      if (done) {
        return
      }
      done = true
      clearTimeout(starting)
      clearInterval(alive)
      if (!failure) {
        resolve()
        return
      }
      // A failed piece leaves later ones queued; stop them so the reply matches what plays.
      if (mine === generation) {
        stopOnDevice()
      }
      reject(failure)
    }
    // A newer speak or stop owns the engine by then, so this one just ends.
    const starting = setTimeout(
      () => settle(mine === generation ? new Error('speech_never_started') : undefined),
      START_TIMEOUT_MS
    )
    const started = (): void => {
      clearTimeout(starting)
      // The engine can finish without reporting it; two quiet checks tell that from a gap.
      alive ??= setInterval(() => {
        void Speech.isSpeakingAsync().then((speaking) => {
          quiet = speaking ? 0 : quiet + 1
          if (quiet >= 2) {
            settle()
          }
        })
      }, ALIVE_CHECK_MS)
    }
    pieces.forEach((piece, index) => {
      Speech.speak(piece, {
        // The app's session is left record-only by the mic, which iOS plays nothing through.
        useApplicationAudioSession: false,
        onStart: started,
        onDone: index === pieces.length - 1 ? () => settle() : undefined,
        // Stopping ends the whole queue.
        onStopped: () => settle(),
        onError: (error) => settle(error)
      })
    })
  })
}

export function stopOnDevice(): void {
  generation++
  void Speech.stop()
}
