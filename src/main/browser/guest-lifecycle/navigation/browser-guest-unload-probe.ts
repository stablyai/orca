import { BROWSER_GUEST_UNLOAD_TIMEOUT_MS } from '../../../../shared/browser/guest-lifecycle/browser-guest-discard-protection'
import {
  canAttemptBrowserGuestUnload,
  clearUnloadAttempt,
  NATIVE_UNLOAD_REPLY_DEADLINE_MS,
  unloadAttempts,
  unloadIdleWaiters,
  unloadPolicyInstalled,
  type UnloadAttempt
} from './browser-guest-unload-policy'

export function waitForBrowserGuestUnloadIdle(
  guest: Electron.WebContents,
  signal?: AbortSignal,
  timeoutMs = 600
): Promise<'idle' | 'prevented' | 'aborted' | 'timed-out'> {
  if (signal?.aborted) {
    return Promise.resolve('aborted')
  }
  if (guest.isDestroyed() || !unloadAttempts.has(guest)) {
    return Promise.resolve('idle')
  }
  return new Promise((resolve) => {
    let settled = false
    const finish = (outcome: 'idle' | 'prevented' | 'aborted' | 'timed-out'): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      signal?.removeEventListener('abort', onAbort)
      guest.off('destroyed', onDestroyed)
      unloadIdleWaiters.get(guest)?.delete(onCleared)
      resolve(outcome)
    }
    const onAbort = (): void => finish('aborted')
    const onDestroyed = (): void => finish('idle')
    const onCleared = (proceed: boolean | null): void =>
      finish(proceed === false ? 'prevented' : 'idle')
    const timer = setTimeout(() => finish('timed-out'), timeoutMs)
    timer.unref?.()
    const waiters = unloadIdleWaiters.get(guest) ?? new Set()
    waiters.add(onCleared)
    unloadIdleWaiters.set(guest, waiters)
    signal?.addEventListener('abort', onAbort, { once: true })
    guest.once('destroyed', onDestroyed)
  })
}

/**
 * Non-destructive beforeunload probe: relies on the guest preload (browser-guest-edit-protection.ts)
 * registering pagehide so Electron emits -before-unload-fired instead of closing the guest outright,
 * and installBrowserGuestUnloadPolicy vetoes that event to keep the guest alive.
 */
export function probeBrowserGuestBeforeUnload(
  guest: Electron.WebContents,
  options: { signal?: AbortSignal; timeoutMs?: number } = {}
): Promise<'allowed' | 'prevented' | 'aborted' | 'timed-out' | 'busy' | 'uninstalled'> {
  if (!unloadPolicyInstalled.has(guest)) {
    return Promise.resolve('uninstalled')
  }
  if (options.signal?.aborted || guest.isDestroyed()) {
    return Promise.resolve('aborted')
  }
  if (!canAttemptBrowserGuestUnload(guest)) {
    return Promise.resolve('busy')
  }
  return new Promise((resolve) => {
    let checked = false
    let settled = false
    const started = performance.now()
    const finish = (
      outcome: 'allowed' | 'prevented' | 'aborted' | 'timed-out',
      awaitingNativeReply = false
    ): void => {
      if (settled) {
        return
      }
      settled = true
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', onAbort)
      if (awaitingNativeReply && !checked) {
        unloadAttempts.set(guest, {})
      } else {
        clearUnloadAttempt(
          guest,
          outcome === 'prevented' ? false : outcome === 'allowed' ? true : null
        )
      }
      try {
        guest.off('did-start-navigation', onMainNav)
        guest.off('destroyed', onGone)
        guest.off('render-process-gone', onGone)
      } catch {
        // Guest may already be disposed.
      }
      resolve(outcome)
    }
    const onAbort = (): void => finish('aborted', true)
    const onGone = (): void => finish('aborted')
    const onMainNav = (details: Electron.WebContentsDidStartNavigationEventParams): void => {
      if (details.isMainFrame && !details.isSameDocument) {
        finish('aborted', true)
      }
    }
    const attempt: UnloadAttempt = {
      prevented: false,
      completeCheck: (proceed) => {
        checked = true
        if (!proceed || attempt.prevented) {
          finish('prevented')
        } else if (performance.now() - started >= NATIVE_UNLOAD_REPLY_DEADLINE_MS) {
          finish('timed-out')
        } else {
          finish('allowed')
        }
      }
    }
    const timer = setTimeout(
      () => finish('timed-out', true),
      options.timeoutMs ?? BROWSER_GUEST_UNLOAD_TIMEOUT_MS
    )
    timer.unref?.()
    guest.on('did-start-navigation', onMainNav)
    guest.once('destroyed', onGone)
    guest.once('render-process-gone', onGone)
    options.signal?.addEventListener('abort', onAbort, { once: true })
    unloadAttempts.set(guest, attempt)
    try {
      guest.close({ waitForBeforeUnload: true })
    } catch {
      finish('aborted')
    }
  })
}
