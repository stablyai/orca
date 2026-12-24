import type { MobileDictationHost } from '../../../dictation/mobile-dictation-host-context'

/**
 * Last started wins: finishes a running dictation into its own draft, then calls `ready`.
 * `failed` when it kept its recording for Retry instead, which a new start would discard.
 */
export function whenDictationSettles(
  host: Pick<MobileDictationHost, 'getDictation' | 'subscribe' | 'stop'>,
  ready: () => void,
  failed: () => void
): () => void {
  const busy = (): boolean => {
    const { isStarting, isRecording, isProcessing } = host.getDictation()
    return isStarting || isRecording || isProcessing
  }
  // A new start would discard a recording kept for Retry.
  const settle = (): void => (host.getDictation().failure ? failed : ready)()
  if (!busy()) {
    settle()
    return () => {}
  }
  let timer: ReturnType<typeof setTimeout> | undefined
  const unsubscribe = host.subscribe(() => {
    if (busy()) {
      return
    }
    clearTimeout(timer)
    // After the host's own render, so the new start sees it idle.
    timer = setTimeout(() => {
      // A Retry may have started since; its words belong to the draft, so keep waiting.
      if (busy()) {
        return
      }
      unsubscribe()
      settle()
    })
  })
  const { isStarting, isRecording } = host.getDictation()
  // Already finishing: a second stop would finish it twice.
  if (isStarting || isRecording) {
    host.stop()
  }
  return () => {
    unsubscribe()
    clearTimeout(timer)
  }
}
