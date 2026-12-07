/** Blocks SharedWorker in isolated browsing contexts once the partition is marked is_guest=true (#56961). */
export function installBrowserGuestSharedWorkerGuard(): void {
  type PolicyDoc = Document & { featurePolicy?: { allowsFeature?: (f: string) => boolean } }
  type GuardWin = Window & typeof globalThis
  type Target = GuardWin | HTMLIFrameElement | HTMLFrameElement | HTMLObjectElement | SharedWorker
  const MARKER = Symbol.for('orca.browserGuestSharedWorkerGuard')
  const isWin = (v: unknown): v is GuardWin => typeof v === 'object' && v !== null && 'frames' in v
  const hasPol = (d: Document | null | undefined): d is PolicyDoc =>
    Boolean(d && 'featurePolicy' in d)
  const def = (t: Target, p: PropertyKey, d: PropertyDescriptor): boolean => {
    try {
      Object.defineProperty(t, p, d)
      return true
    } catch {
      return false
    }
  }
  const iso = (t: Window): boolean =>
    t.crossOriginIsolated ||
    (hasPol(t.document) &&
      t.document.featurePolicy?.allowsFeature?.('cross-origin-isolated') === false)
  let mayBeIso = iso(window)
  if (!mayBeIso && window.top && window.top !== window) {
    try {
      mayBeIso = iso(window.top)
    } catch {
      mayBeIso = true
    }
  }
  if (!mayBeIso) {
    return
  }
  const guard = (c: unknown): void => {
    try {
      if (
        !isWin(c) ||
        Object.getOwnPropertyDescriptor(c, MARKER)?.value === true ||
        typeof c.SharedWorker !== 'function'
      ) {
        return
      }
      const SW = c.SharedWorker
      const Err = c.DOMException ?? DOMException
      const sw = new Proxy(SW, {
        construct() {
          throw new Err('SharedWorker unavailable after noopener popup.', 'SecurityError')
        }
      })
      const desc = { configurable: true, writable: true, value: sw }
      void (SW.prototype && def(SW.prototype, 'constructor', desc))
      if (!def(c, 'SharedWorker', desc)) {
        try {
          c.SharedWorker = sw
        } catch {}
      }
      def(c, MARKER, { value: true })
      // Guard same-origin child windows synchronously (e.g. about:blank iframes) before async frame-created injection runs.
      for (const el of [c.HTMLIFrameElement, c.HTMLFrameElement, c.HTMLObjectElement]) {
        const proto = el?.prototype
        for (const prop of ['contentWindow', 'contentDocument'] as const) {
          const pd = proto ? Object.getOwnPropertyDescriptor(proto, prop) : undefined
          const get = pd?.get
          if (proto && pd?.configurable && get) {
            def(proto, prop, {
              configurable: true,
              enumerable: pd.enumerable ?? true,
              get() {
                const v: unknown = get.call(this)
                const doc =
                  typeof v === 'object' && v !== null && 'defaultView' in v ? v.defaultView : null
                guard(prop === 'contentWindow' ? v : doc)
                return v
              }
            })
          }
        }
      }
      for (let i = 0; i < c.frames.length; i++) {
        guard(c.frames[i])
      }
    } catch {}
  }
  guard(window)
}
