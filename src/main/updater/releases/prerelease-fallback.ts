import type { CheckFailureSource } from '../lifecycle/updater-state'
import { isMissingUpdateManifestFailure } from './updater-fallback'

type PrereleaseFallbackContext = {
  primaryTag: string
  fallbackTag: string
  // Primary cleanup may run after fallback starts; fallback needs attempt-scoped state, not mutable globals.
  userInitiated: boolean
  suppressedPrimaryPromiseFailureKey: string | null
  suppressedPrimaryEventFailure: { failureKey: string; error: unknown } | null
  suppressedFallbackPromiseFailureKey: string | null
  suppressedFallbackEventFailureKey: string | null
  fallbackResultHandled: boolean
  fallbackCheckingForUpdateSeen: boolean
  retryLaunched: boolean
}

export function getCheckFailureKey(message: string, userInitiated?: boolean): string {
  return `${userInitiated ? 'user' : 'auto'}:${message}`
}

/** One retry on the previous prerelease when the newest lacks its manifest, reporting each failure once. */
export class PrereleaseFallback {
  private context: PrereleaseFallbackContext | null = null

  arm(context: PrereleaseFallbackContext | null): void {
    this.context = context
  }

  clear(): void {
    this.context = null
  }

  getUserInitiated(): boolean | null {
    return this.unsettledRetry()?.userInitiated ?? null
  }

  markChecking(): void {
    const retry = this.unsettledRetry()
    if (retry) {
      retry.fallbackCheckingForUpdateSeen = true
    }
  }

  consumeResult(): { userInitiated: boolean } | null {
    const retry = this.unsettledRetry()
    if (!retry) {
      return null
    }
    retry.fallbackResultHandled = true
    this.clearIfSettled()
    return { userInitiated: retry.userInitiated }
  }

  /** The error event reported this failure; ignore the promise rejection that repeats it. */
  suppressPromiseFailure(message: string): void {
    const retry = this.unsettledRetry()
    if (retry) {
      retry.suppressedFallbackPromiseFailureKey = getCheckFailureKey(message, retry.userInitiated)
    }
  }

  /** The promise rejection reported this failure; ignore the error event that repeats it. */
  suppressEventFailure(message: string): void {
    const retry = this.unsettledRetry()
    if (retry) {
      retry.suppressedFallbackEventFailureKey = getCheckFailureKey(message, retry.userInitiated)
    }
  }

  consumeSuppressedEvent(message: string, error: unknown): boolean {
    const context = this.context
    if (!context?.retryLaunched) {
      return false
    }
    const failureKey = getCheckFailureKey(message, context.userInitiated)
    const primaryEvent = context.suppressedPrimaryEventFailure
    // After fallback starts, identical messages may be its own errors; message matching alone is unsafe.
    if (
      primaryEvent?.failureKey === failureKey &&
      (primaryEvent.error === error || !context.fallbackCheckingForUpdateSeen)
    ) {
      context.suppressedPrimaryEventFailure = null
      this.clearIfSettled()
      return true
    }
    if (context.suppressedFallbackEventFailureKey === failureKey) {
      context.suppressedFallbackEventFailureKey = null
      this.clearIfSettled()
      return true
    }
    return false
  }

  consumeSuppressedPromise(source: CheckFailureSource, failureKey: string): boolean {
    const context = this.context
    if (source === 'promise' && context?.suppressedPrimaryPromiseFailureKey === failureKey) {
      context.suppressedPrimaryPromiseFailureKey = null
    } else if (
      source === 'fallback-promise' &&
      context?.suppressedFallbackPromiseFailureKey === failureKey
    ) {
      context.suppressedFallbackPromiseFailureKey = null
    } else {
      return false
    }
    this.clearIfSettled()
    return true
  }

  /** Claims the single retry, or returns null when this failure does not earn one. */
  beginRetry(failure: {
    message: string
    userInitiated: boolean
    source: CheckFailureSource
    failureKey: string
    error: unknown
  }): { primaryTag: string; fallbackTag: string } | null {
    const context = this.context
    if (!context || context.retryLaunched || !isMissingUpdateManifestFailure(failure.message)) {
      return null
    }
    const { source, failureKey, error } = failure
    context.retryLaunched = true
    context.userInitiated = failure.userInitiated
    context.suppressedPrimaryPromiseFailureKey = source === 'event' ? failureKey : null
    context.suppressedPrimaryEventFailure = source === 'promise' ? { failureKey, error } : null
    context.fallbackCheckingForUpdateSeen = false
    return context
  }

  private unsettledRetry(): PrereleaseFallbackContext | null {
    return this.context?.retryLaunched && !this.context.fallbackResultHandled ? this.context : null
  }

  private clearIfSettled(): void {
    if (
      this.context?.fallbackResultHandled &&
      !this.context.suppressedPrimaryPromiseFailureKey &&
      !this.context.suppressedPrimaryEventFailure &&
      !this.context.suppressedFallbackPromiseFailureKey &&
      !this.context.suppressedFallbackEventFailureKey
    ) {
      this.clear()
    }
  }
}
