/**
 * Runs serialized in the page's main world only on cross-origin isolated documents.
 * If the session's StoragePartition was marked is_guest=true by an earlier guest noopener popup,
 * Chromium's SharedWorkerServiceImpl::CreateWorker trips BrowsingInstance's
 * CHECK(is_fixed_storage_partition) and aborts the entire IDE with SIGTRAP (#56961).
 */
export function installBrowserGuestSharedWorkerGuard(isBlocked: () => boolean): void {
  if (!window.crossOriginIsolated || typeof window.SharedWorker !== 'function') {
    return
  }
  const NativeSharedWorker = window.SharedWorker
  const guarded = new Proxy(NativeSharedWorker, {
    construct(target, argArray, newTarget) {
      if (isBlocked()) {
        throw new DOMException(
          'SharedWorker is unavailable in this cross-origin isolated page after a noopener popup in this browser session.',
          'SecurityError'
        )
      }
      return Reflect.construct(target, argArray, newTarget)
    }
  })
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
