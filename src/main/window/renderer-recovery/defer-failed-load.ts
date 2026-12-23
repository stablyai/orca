import { quitAttemptCoordinator } from '../quit-attempt-coordinator'

// Electron can reject the load during teardown before posting render-process-gone.
const PROCESS_GONE_GRACE_MS = 250

export function deferFailedLoad(isRecoveryPending: () => boolean, resume: () => void): () => void {
  let cancelled = false
  let unregister: (() => void) | undefined
  const decide = (): void => {
    if (cancelled) {
      return
    }
    if (isRecoveryPending() || quitAttemptCoordinator.hasActiveAttempt()) {
      // A veto can outlast the scheduled retry. Wait for all windows to clear their quit flags.
      unregister ??= quitAttemptCoordinator.registerParticipant({
        onQuitAttemptAborted: () => queueMicrotask(decide)
      })
    } else {
      resume()
    }
  }
  const timer = setTimeout(decide, PROCESS_GONE_GRACE_MS)
  timer.unref?.()
  return () => {
    cancelled = true
    clearTimeout(timer)
    unregister?.()
  }
}
