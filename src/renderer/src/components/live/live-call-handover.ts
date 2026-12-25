import { useAppStore } from '@/store'
import { subscribeAppStoreKeys } from '@/store/use-app-store-keys'

const DICTATION_HANDOVER_TIMEOUT_MS = 5000

export const delay = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms))

/**
 * The text of the turn a closed lane was still sending, if the chat turns it down within `ms`.
 * An answer that comes later still counts: a refusal then goes to `keepLate`.
 */
export async function refusedSoon(
  refused: Promise<{ text: string } | null>,
  ms: number,
  keepLate: (text: string) => void
): Promise<string> {
  const back = await Promise.race([refused, delay(ms)])
  if (back === undefined) {
    void refused.then((turn) => turn && keepLate(turn.text))
  }
  return back?.text ?? ''
}

/** Resolves once dictation has landed its words and let go of the microphone. */
export function dictationIdle(): Promise<void> {
  return new Promise((resolve) => {
    const done = (): void => {
      clearTimeout(timer)
      unsubscribe()
      resolve()
    }
    const timer = setTimeout(done, DICTATION_HANDOVER_TIMEOUT_MS)
    const unsubscribe = subscribeAppStoreKeys(['dictationState'], () => {
      if (useAppStore.getState().dictationState === 'idle') {
        done()
      }
    })
  })
}
