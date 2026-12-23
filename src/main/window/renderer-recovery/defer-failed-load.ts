import type { WebContents } from 'electron'
import { quitAttemptCoordinator } from '../quit-attempt-coordinator'

// Electron can reject the load during teardown before posting render-process-gone.
const PROCESS_GONE_GRACE_MS = 250

export type ReplacementResult = 'none' | 'failed' | 'timeout'

export function deferFailedLoad(
  contents: WebContents,
  isRecoveryPending: () => boolean,
  timeoutMs: number,
  resume: (replacement: ReplacementResult) => void
) {
  let startedAt = Date.now()
  let cancelled = false
  let unregister: (() => void) | undefined
  let graceElapsed = false
  let navigation: 'none' | 'loading' | 'committed' | 'failed' = 'none'
  let expired = false
  let staleFinish = false
  let deadline: ReturnType<typeof setTimeout> | undefined

  const decide = (): void => {
    if (cancelled || !graceElapsed) {
      return
    }
    if (isRecoveryPending() || quitAttemptCoordinator.hasActiveAttempt()) {
      // A veto can outlast the scheduled retry. Wait for all windows to clear their quit flags.
      unregister ??= quitAttemptCoordinator.registerParticipant({
        onQuitAttemptAborted: () => queueMicrotask(decide)
      })
    } else if (expired) {
      resume('timeout')
    } else if (navigation === 'none' || navigation === 'failed') {
      resume(navigation)
    }
  }
  const timer = setTimeout(() => {
    graceElapsed = true
    decide()
  }, PROCESS_GONE_GRACE_MS)
  timer.unref?.()

  const expire = (): void => {
    expired = true
    decide()
  }
  const checkProgress = (): void => {
    if (navigation === 'committed') {
      deadline = setTimeout(expire, Math.max(0, startedAt + 2 * timeoutMs - Date.now()))
      deadline.unref?.()
    } else {
      expire()
    }
  }
  const started = (event: Electron.WebContentsDidStartNavigationEventParams): void => {
    if (!event.isMainFrame || event.isSameDocument) {
      return
    }
    navigation = 'loading'
    // All provisional replacements share a deadline, even if one fails and another starts.
    deadline ??= setTimeout(checkProgress, timeoutMs)
    deadline.unref?.()
  }
  const committed = (): void => {
    if (navigation === 'loading') {
      navigation = 'committed'
    }
  }
  const failed = (
    _: Electron.Event,
    _code: number,
    _desc: string,
    _url: string,
    main: boolean
  ): void => {
    if (main && (navigation === 'loading' || navigation === 'committed')) {
      navigation = 'failed'
      decide()
    }
  }
  contents.on('did-start-navigation', started)
  contents.on('did-navigate', committed)
  contents.on('did-fail-provisional-load', failed)
  contents.on('did-fail-load', failed)
  return {
    get staleFinish() {
      return staleFinish
    },
    get startedAt() {
      return startedAt
    },
    notifySystemResume() {
      startedAt = Date.now()
      if (deadline && !expired) {
        clearTimeout(deadline)
        deadline = setTimeout(checkProgress, timeoutMs)
        deadline.unref?.()
      }
    },
    acceptFinish() {
      staleFinish = navigation !== 'committed'
      return !staleFinish
    },
    cancel() {
      cancelled = true
      clearTimeout(timer)
      clearTimeout(deadline)
      unregister?.()
      contents.off('did-start-navigation', started)
      contents.off('did-navigate', committed)
      contents.off('did-fail-provisional-load', failed)
      contents.off('did-fail-load', failed)
    }
  }
}
