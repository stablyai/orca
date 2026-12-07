/** Blocks SharedWorker in isolated browsing contexts once the partition is marked is_guest=true (#56961). */
export function installBrowserGuestSharedWorkerGuard(isBlocked: () => boolean): void {
  type PolicyDoc = Document & { featurePolicy?: { allowsFeature?: (f: string) => boolean } }
  type GuardWin = Window & typeof globalThis
  type Target = GuardWin | HTMLIFrameElement | HTMLFrameElement | HTMLObjectElement | SharedWorker
  const MARKER = Symbol.for('orca.browserGuestSharedWorkerGuard')
  const [{ defineProperty: nDef, getOwnPropertyDescriptor: nDesc }, nProxy] = [Object, Proxy]
  const { apply: nApply, construct: nConstruct } = Reflect
  const isWin = (v: unknown): v is GuardWin => typeof v === 'object' && v !== null && 'frames' in v
  const pol = (d: Document | null | undefined): d is PolicyDoc => Boolean(d && 'featurePolicy' in d)
  const descOf = (value: unknown) => ({ configurable: true, writable: true, value })
  const def = (t: Target, p: PropertyKey, d: PropertyDescriptor): boolean => {
    try {
      return (nDef(t, p, d), true)
    } catch {
      return false
    }
  }
  const iso = (t: Window): boolean =>
    t.crossOriginIsolated ||
    (pol(t.document) &&
      t.document.featurePolicy?.allowsFeature?.('cross-origin-isolated') === false)
  try {
    if (!iso(window) && !(window.top && window.top !== window && iso(window.top))) {
      return
    }
  } catch {}
  const guard = (c: unknown): void => {
    try {
      if (!isWin(c) || nDesc(c, MARKER)?.value || typeof c.SharedWorker !== 'function') {
        return
      }
      const [SW, Err] = [c.SharedWorker, c.DOMException ?? DOMException]
      const sw = new nProxy(SW, {
        construct: (t, args, nt) => {
          let block = true
          try {
            block = isBlocked() === true
          } catch {}
          if (block) {
            throw new Err('SharedWorker unavailable after noopener popup.', 'SecurityError')
          }
          return nConstruct(t, args, nt)
        }
      })
      const desc = descOf(sw)
      void (SW.prototype && def(SW.prototype, 'constructor', desc))
      if (!def(c, 'SharedWorker', desc)) {
        try {
          c.SharedWorker = sw
        } catch {}
      }
      def(c, MARKER, { value: true })
      // Guard same-origin child windows synchronously (about:blank iframes/popups) before SharedWorker is captured.
      const wrapWin = (w: unknown) => (guard(w), w)
      if (typeof c.open === 'function') {
        const open = new nProxy(c.open, { apply: (t, self, a) => wrapWin(nApply(t, self ?? c, a)) })
        def(c, 'open', descOf(open))
      }
      for (const el of [c.HTMLIFrameElement, c.HTMLFrameElement, c.HTMLObjectElement]) {
        const proto = el?.prototype
        for (const prop of ['contentWindow', 'contentDocument'] as const) {
          const pd = proto ? nDesc(proto, prop) : undefined
          const get = pd?.configurable ? pd.get : undefined
          if (proto && get) {
            def(proto, prop, {
              configurable: true,
              enumerable: pd?.enumerable ?? true,
              get() {
                const v: unknown = get.call(this)
                const isDoc = typeof v === 'object' && v !== null && 'defaultView' in v
                return (guard(prop === 'contentWindow' ? v : isDoc ? v.defaultView : null), v)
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
