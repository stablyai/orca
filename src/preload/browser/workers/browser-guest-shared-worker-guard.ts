/** True for a cross-origin isolated document, or a subframe whose top is isolated or cross-origin. */
export function mayBeCrossOriginIsolatedContext(): boolean {
  if (window.crossOriginIsolated) {
    return true
  }
  if (!window.top || window.top === window) {
    return false
  }
  try {
    return Boolean(window.top.crossOriginIsolated)
  } catch {
    return true
  }
}

/** Blocks SharedWorker in isolated browsing contexts once the partition is marked is_guest=true (#56961). */
export function installBrowserGuestSharedWorkerGuard(): void {
  if (typeof window.SharedWorker !== 'function') {
    return
  }
  let mayBeIsolated = Boolean(window.crossOriginIsolated)
  if (!mayBeIsolated && window.top && window.top !== window) {
    try {
      mayBeIsolated = Boolean(window.top.crossOriginIsolated)
    } catch {
      mayBeIsolated = true
    }
  }
  if (!mayBeIsolated) {
    return
  }
  const NativeSharedWorker = window.SharedWorker
  const guarded = new Proxy(NativeSharedWorker, {
    construct() {
      throw new DOMException(
        'SharedWorker is unavailable in this cross-origin isolated page after a noopener popup in this browser session.',
        'SecurityError'
      )
    }
  })
  try {
    if (NativeSharedWorker.prototype) {
      Object.defineProperty(NativeSharedWorker.prototype, 'constructor', {
        configurable: true,
        writable: true,
        value: guarded
      })
    }
  } catch {}
  try {
    Object.defineProperty(window, 'SharedWorker', {
      configurable: true,
      writable: true,
      value: guarded
    })
  } catch {
    try {
      window.SharedWorker = guarded
    } catch {}
  }
}
