/** Blocks SharedWorker in isolated browsing contexts once the partition is marked is_guest=true (#56961). */
export function installBrowserGuestSharedWorkerGuard(): void {
  type PolicyDoc = Document & { featurePolicy?: { allowsFeature?: (feature: string) => boolean } }
  type GuardedWindow = Window & typeof globalThis
  type EmbeddedFrameProto = HTMLIFrameElement | HTMLFrameElement | HTMLObjectElement
  const GUARD_MARKER = Symbol.for('orca.browserGuestSharedWorkerGuard')
  const isWindowObject = (value: unknown): value is GuardedWindow =>
    typeof value === 'object' && value !== null && 'frames' in value
  const hasFeaturePolicy = (doc: Document | null | undefined): doc is PolicyDoc =>
    Boolean(doc && 'featurePolicy' in doc)
  const hasDefaultView = (value: unknown): value is { defaultView: Window | null } =>
    typeof value === 'object' && value !== null && 'defaultView' in value
  const isPossiblyIsolated = (target: Window): boolean => {
    if (target.crossOriginIsolated) {
      return true
    }
    const policy = hasFeaturePolicy(target.document) ? target.document.featurePolicy : undefined
    return (
      typeof policy?.allowsFeature === 'function' &&
      policy.allowsFeature('cross-origin-isolated') === false
    )
  }
  let mayBeIsolated = isPossiblyIsolated(window)
  if (!mayBeIsolated && window.top && window.top !== window) {
    try {
      mayBeIsolated = isPossiblyIsolated(window.top)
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
        !isWindowObject(candidate) ||
        Object.getOwnPropertyDescriptor(candidate, GUARD_MARKER)?.value === true
      ) {
        return
      }
      const NativeSharedWorker = candidate.SharedWorker
      if (typeof NativeSharedWorker !== 'function') {
        return
      }
      const ErrorCtor = candidate.DOMException ?? DOMException
      const guarded = new Proxy(NativeSharedWorker, {
        construct() {
          throw new ErrorCtor(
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
        Object.defineProperty(candidate, 'SharedWorker', {
          configurable: true,
          writable: true,
          value: guarded
        })
      } catch {
        try {
          candidate.SharedWorker = guarded
        } catch {}
      }
      try {
        Object.defineProperty(candidate, GUARD_MARKER, { value: true })
      } catch {}
      // Guard same-origin child windows synchronously (e.g. about:blank iframes) before async frame-created injection runs.
      const wrapGetter = (
        proto: EmbeddedFrameProto | undefined,
        prop: 'contentWindow' | 'contentDocument',
        pickWindow: (value: unknown) => unknown
      ): void => {
        const desc = proto ? Object.getOwnPropertyDescriptor(proto, prop) : undefined
        const originalGet = desc?.get
        if (!proto || !desc?.configurable || !originalGet) {
          return
        }
        try {
          Object.defineProperty(proto, prop, {
            configurable: true,
            enumerable: desc.enumerable ?? true,
            get() {
              const value: unknown = originalGet.call(this)
              guardWindow(pickWindow(value))
              return value
            }
          })
        } catch {}
      }
      for (const proto of [
        candidate.HTMLIFrameElement?.prototype,
        candidate.HTMLFrameElement?.prototype,
        candidate.HTMLObjectElement?.prototype
      ]) {
        wrapGetter(proto, 'contentWindow', (value) => value)
        wrapGetter(proto, 'contentDocument', (value) =>
          hasDefaultView(value) ? value.defaultView : null
        )
      }
      for (let i = 0; i < candidate.frames.length; i++) {
        guardWindow(candidate.frames[i])
      }
    } catch {}
  }

  guardWindow(window)
}
