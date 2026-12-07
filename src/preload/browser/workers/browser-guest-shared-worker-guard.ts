/** Blocks SharedWorker in isolated browsing contexts once the partition is marked is_guest=true (#56961). */
export function installBrowserGuestSharedWorkerGuard(): void {
  type PolicyDoc = Document & { featurePolicy?: { allowsFeature?: (feature: string) => boolean } }
  type GuardedWindow = Window & typeof globalThis
  type FrameProto = HTMLIFrameElement | HTMLFrameElement | HTMLObjectElement
  type DefineTarget = GuardedWindow | FrameProto | SharedWorker
  const MARKER = Symbol.for('orca.browserGuestSharedWorkerGuard')
  const isWin = (v: unknown): v is GuardedWindow =>
    typeof v === 'object' && v !== null && 'frames' in v
  const hasPolicy = (d: Document | null | undefined): d is PolicyDoc =>
    Boolean(d && 'featurePolicy' in d)
  const define = (target: DefineTarget, prop: PropertyKey, desc: PropertyDescriptor): boolean => {
    try {
      Object.defineProperty(target, prop, desc)
      return true
    } catch {
      return false
    }
  }
  const isIsolated = (t: Window): boolean =>
    t.crossOriginIsolated ||
    (hasPolicy(t.document) &&
      t.document.featurePolicy?.allowsFeature?.('cross-origin-isolated') === false)
  let mayBeIsolated = isIsolated(window)
  if (!mayBeIsolated && window.top && window.top !== window) {
    try {
      mayBeIsolated = isIsolated(window.top)
    } catch {
      mayBeIsolated = true
    }
  }
  if (!mayBeIsolated) {
    return
  }
  const guardWindow = (candidate: unknown): void => {
    try {
      if (
        !isWin(candidate) ||
        Object.getOwnPropertyDescriptor(candidate, MARKER)?.value === true ||
        typeof candidate.SharedWorker !== 'function'
      ) {
        return
      }
      const NativeSW = candidate.SharedWorker
      const ErrorCtor = candidate.DOMException ?? DOMException
      const guarded = new Proxy(NativeSW, {
        construct() {
          throw new ErrorCtor(
            'SharedWorker is unavailable in this cross-origin isolated page after a noopener popup in this browser session.',
            'SecurityError'
          )
        }
      })
      const propDesc = { configurable: true, writable: true, value: guarded }
      if (NativeSW.prototype) {
        define(NativeSW.prototype, 'constructor', propDesc)
      }
      if (!define(candidate, 'SharedWorker', propDesc)) {
        try {
          candidate.SharedWorker = guarded
        } catch {}
      }
      define(candidate, MARKER, { value: true })
      // Guard same-origin child windows synchronously (e.g. about:blank iframes) before async frame-created injection runs.
      for (const proto of [
        candidate.HTMLIFrameElement?.prototype,
        candidate.HTMLFrameElement?.prototype,
        candidate.HTMLObjectElement?.prototype
      ]) {
        for (const prop of ['contentWindow', 'contentDocument'] as const) {
          const desc = proto ? Object.getOwnPropertyDescriptor(proto, prop) : undefined
          const get = desc?.get
          if (proto && desc?.configurable && get) {
            define(proto, prop, {
              configurable: true,
              enumerable: desc.enumerable ?? true,
              get() {
                const v: unknown = get.call(this)
                guardWindow(
                  prop === 'contentWindow'
                    ? v
                    : typeof v === 'object' && v !== null && 'defaultView' in v
                      ? v.defaultView
                      : null
                )
                return v
              }
            })
          }
        }
      }
      for (let i = 0; i < candidate.frames.length; i++) {
        guardWindow(candidate.frames[i])
      }
    } catch {}
  }
  guardWindow(window)
}
