import type { WebContents } from 'electron'
import { isSystemSessionEnding } from '../crash-reporting/process-exits/expected-teardown-state'
import { isNativeUpdateInstallUnderWay, isQuittingForUpdate } from '../updater/updater-service-slot'
import { hasFullTrustWindow } from './app-window-registry'

export type QuitAttemptParticipant = {
  /** Clean up this window's timers and in-flight close state when any window aborts the quit attempt. */
  onQuitAttemptAborted(attemptId: number): void
}

export type QuitRendererAckWatchdog = {
  arm(requestId: number, attemptId: number | null): void
  acknowledge(requestId: unknown): void
  clear(): void
  clearIfQuitAttempt(): void
  windowClosed(): void
}

let nextAttemptId = 0
let activeAttemptId: number | null = null
const participants = new Set<QuitAttemptParticipant>()

export const quitAttemptCoordinator = {
  /** Start a cancelable quit attempt if one is not already active; returns its attempt ID. */
  beginAttempt(): number {
    if (activeAttemptId !== null) {
      return activeAttemptId
    }
    activeAttemptId = ++nextAttemptId
    return activeAttemptId
  },

  /** Clear the active cancelable attempt without broadcasting an abort (e.g. non-cancelable install or OS shutdown). */
  clearActiveAttempt(): void {
    activeAttemptId = null
  },

  hasActiveAttempt(): boolean {
    return activeAttemptId !== null
  },

  isAttemptActive(attemptId: number | null): boolean {
    return attemptId !== null && activeAttemptId === attemptId
  },

  /** Register a window lifecycle to clean up when the active quit attempt is aborted. */
  registerParticipant(participant: QuitAttemptParticipant): () => void {
    participants.add(participant)
    return () => {
      participants.delete(participant)
    }
  },

  /** Abort the active quit attempt and clean up every participating window. */
  abortAttempt(): number | null {
    const abortedId = activeAttemptId
    if (abortedId === null) {
      return null
    }
    activeAttemptId = null
    for (const participant of Array.from(participants)) {
      try {
        participant.onQuitAttemptAborted(abortedId)
      } catch (error) {
        console.warn('[quit] Failed to clean up quit participant on abort:', error)
      }
    }
    return abortedId
  },

  resetForTests(): void {
    activeAttemptId = null
    nextAttemptId = 0
    participants.clear()
  }
}

/** Shared quit-ack watchdog bound to a quit attempt ID so retries after abort always get a fresh deadline. */
export function createQuitRendererAckWatchdog(args: {
  readonly contents: WebContents
  readonly onQuitAborted?: () => void
  readonly timeoutMs: number
  readonly onTimeout: () => void
}): QuitRendererAckWatchdog {
  let requestId: number | null = null
  let attemptId: number | null = null
  let timer: ReturnType<typeof setTimeout> | null = null

  const stopTimer = (): void => {
    requestId = null
    if (timer) {
      clearTimeout(timer)
      timer = null
    }
  }

  const clear = (): void => {
    stopTimer()
    attemptId = null
    args.contents.removeListener('did-navigate', onDocumentLost)
  }

  const onDocumentLost = (): void => {
    const pending = quitAttemptCoordinator.isAttemptActive(attemptId)
    clear()
    if (
      pending &&
      !isSystemSessionEnding() &&
      !isQuittingForUpdate() &&
      !isNativeUpdateInstallUnderWay()
    ) {
      args.onQuitAborted?.()
    }
  }

  return {
    arm(nextRequestId, nextAttemptId) {
      if (attemptId !== nextAttemptId) {
        clear()
      }
      requestId = nextRequestId
      attemptId = nextAttemptId
      if (timer) {
        return
      }
      timer = setTimeout(() => {
        const firedAttemptId = attemptId
        clear()
        if (firedAttemptId !== null && !quitAttemptCoordinator.isAttemptActive(firedAttemptId)) {
          return
        }
        args.onTimeout()
      }, args.timeoutMs)
      timer.unref?.()
    },
    acknowledge(ackedRequestId) {
      if (requestId !== null && ackedRequestId === requestId) {
        // Receipt stops the deadline. Only this document can still answer the question.
        stopTimer()
        if (attemptId !== null) {
          args.contents.removeListener('did-navigate', onDocumentLost)
          args.contents.once('did-navigate', onDocumentLost)
        }
      }
    },
    clear,
    windowClosed() {
      // A crash also closes the window. Keep the existing last-window quit.
      if (attemptId !== null && hasFullTrustWindow()) {
        onDocumentLost()
      } else {
        clear()
      }
    },
    clearIfQuitAttempt() {
      if (attemptId !== null) {
        clear()
      }
    }
  }
}
