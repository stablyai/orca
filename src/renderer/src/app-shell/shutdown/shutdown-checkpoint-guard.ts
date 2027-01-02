import {
  clearShutdownCheckpointFailureReason,
  formatShutdownCheckpointFailureReason,
  ORCA_RENDERER_SHUTDOWN_CHECKPOINT_FAILED_EVENT,
  ORCA_RENDERER_UNLOAD_PREVENTED_EVENT,
  publishShutdownCheckpointFailureReason
} from '#shared/app-lifecycle/shutdown/renderer-shutdown-events'
import { recordRendererCrashBreadcrumb } from '../../diagnostics/crash-reporting/crash-breadcrumb-recorder'

type ShutdownCheckpointGuard = {
  persistOnce: () => boolean
  renew: () => void
  abortAfterCheckpointFailure: () => void
  abandonAttempt: () => void
}

// Report checkpoint causes or reproducible failures strand users on old builds behind symptom-only errors (STA-5505).
function reportShutdownCheckpointFailure(error: unknown): void {
  console.error('[app] Shutdown checkpoint persist failed:', error)
  const message = formatShutdownCheckpointFailureReason(error)
  publishShutdownCheckpointFailureReason(message)
  recordRendererCrashBreadcrumb('renderer_shutdown_checkpoint_failed', { message })
}

export function createShutdownCheckpointGuard(
  persist: () => void,
  abandonPersistAttempt?: () => void
): ShutdownCheckpointGuard {
  let persisted = false
  return {
    persistOnce(): boolean {
      if (persisted) {
        return true
      }
      try {
        persist()
      } catch (error) {
        // Browser event targets swallow exceptions; return failure so callers can cancel unload and retry.
        reportShutdownCheckpointFailure(error)
        return false
      }
      persisted = true
      clearShutdownCheckpointFailureReason()
      return true
    },
    renew(): void {
      // A window without a checkpoint takes its first one when it unloads.
      if (!persisted) {
        return
      }
      try {
        persist()
      } catch (error) {
        console.error('[app] Shutdown checkpoint renewal failed; keeping the earlier one', error)
      }
    },
    abortAfterCheckpointFailure(): void {
      persisted = false
    },
    abandonAttempt(): void {
      persisted = false
      abandonPersistAttempt?.()
    }
  }
}

export function createShutdownCheckpointBeforeUnloadHandler(
  guard: ShutdownCheckpointGuard,
  onNativeUnloadVetoed?: () => void
): (event: Event) => void {
  return (event): void => {
    if (!guard.persistOnce()) {
      event.currentTarget?.dispatchEvent(new Event(ORCA_RENDERER_SHUTDOWN_CHECKPOINT_FAILED_EVENT))
      event.preventDefault()
      // Synthetic close/restart dispatchers report their own veto; browser reloads have no caller to tell the user.
      if (event.isTrusted) {
        onNativeUnloadVetoed?.()
      }
    }
  }
}

export function preventUnloadAndScheduleShutdownCheckpointReset(
  event: Event,
  eventTarget: EventTarget
): void {
  event.preventDefault()
  // Paired web lacks will-prevent-unload; reset successful checkpoints after all beforeunload listeners finish.
  queueMicrotask(() => {
    eventTarget.dispatchEvent(new Event(ORCA_RENDERER_UNLOAD_PREVENTED_EVENT))
  })
}
