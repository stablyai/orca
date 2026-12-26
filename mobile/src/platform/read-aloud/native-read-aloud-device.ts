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
  await new Promise<void>((resolve) => {
    if (pieces.length === 0) {
      resolve()
      return
    }
    // Stopping ends the whole queue, so the first stop or error settles it.
    const settle = () => resolve()
    pieces.forEach((piece, index) => {
      Speech.speak(piece, {
        onDone: index === pieces.length - 1 ? settle : undefined,
        onStopped: settle,
        // A failed piece leaves later ones queued; stop them so the reply matches what plays.
        onError: () => {
          stopOnDevice()
          settle()
        }
      })
    })
  })
}

export function stopOnDevice(): void {
  generation++
  void Speech.stop()
}
