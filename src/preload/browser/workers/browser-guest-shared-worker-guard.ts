/** Blocks SharedWorker in isolated browsing contexts once the partition is marked is_guest=true (#56961). */
export function installBrowserGuestSharedWorkerGuard(isBlocked: () => boolean): void {
  type PolicyDoc = Document & { featurePolicy?: { allowsFeature?: (f: string) => boolean } }
  type GuardWin = Window & typeof globalThis
  type Target = GuardWin | Node | Range | SharedWorker
  type Fn = (...a: unknown[]) => unknown
  const MARKER = Symbol.for('orca.browserGuestSharedWorkerGuard')
  const [{ defineProperty: nDef, getOwnPropertyDescriptor: nDesc }, nProxy] = [Object, Proxy]
  const { apply: nApply, construct: nConstruct } = Reflect
  const isObj = (v: unknown): v is Record<PropertyKey, unknown> =>
    Boolean(v && typeof v === 'object')
  const isFn = (v: unknown): v is Fn => typeof v === 'function'
  const isWin = (v: unknown): v is GuardWin => isObj(v) && 'frames' in v
  const pol = (d: Document | null | undefined): d is PolicyDoc => Boolean(d && 'featurePolicy' in d)
  const descOf = (value: unknown) => ({ configurable: true, writable: true, value })
  const tap = (v: unknown, cb: (x: unknown) => void) => (cb(v), v)
  const def = (t: Target, p: PropertyKey, d: PropertyDescriptor): boolean => {
    try {
      return (nDef(t, p, d), true)
    } catch {
      return false
    }
  }
  const fpOff = (d: Document | null | undefined) =>
    pol(d) && d.featurePolicy?.allowsFeature?.('cross-origin-isolated') === false
  const iso = (t: Window): boolean => t.crossOriginIsolated || fpOff(t.document)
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
      const getLen = nDesc(c, 'length')?.get
      const nRoot = c.Node?.prototype.getRootNode
      const nQsa = c.ShadowRoot?.prototype.querySelectorAll
      const scan = (w: unknown): void => {
        try {
          if (isWin(w)) {
            const n = Number(w === c && getLen ? nApply(getLen, c, []) : w.length)
            for (let i = 0; i < n; i++) {
              guard(w[i])
            }
          }
        } catch {}
      }
      const scanTarget = (t: unknown, sr: unknown): void => {
        scan(c)
        try {
          const src = isObj(t) && 'commonAncestorContainer' in t ? t.commonAncestorContainer : t
          const doc = (isObj(src) && src.ownerDocument) || src
          const v = isObj(doc) ? doc.defaultView : null
          void (v && v !== c && scan(v))
          if (typeof nQsa === 'function' && c.ShadowRoot && sr instanceof c.ShadowRoot) {
            const els = nApply(nQsa, sr, ['iframe,frame,object'])
            for (let i = 0; i < els.length; i++) {
              const el: unknown = els[i]
              void (isObj(el) && 'contentWindow' in el && guard(el.contentWindow))
            }
          }
        } catch {}
      }
      const run = (fn: Fn) =>
        new nProxy(fn, {
          apply(t, self, a) {
            let sr: unknown
            try {
              if (typeof nRoot === 'function' && c.Node && self instanceof c.Node) {
                sr = nApply(nRoot, self, [])
              }
            } catch {}
            try {
              return nApply(t, self, a)
            } finally {
              scanTarget(self, sr)
            }
          }
        })
      const after = (fn: Fn, cb: (v: unknown) => void, fb?: unknown) =>
        new nProxy(fn, { apply: (t, s, a) => tap(nApply(t, s ?? fb, a), cb) })
      const wrapGet = (p: Target | undefined, k: string, cb: (v: unknown) => void) => {
        const pd = p ? nDesc(p, k) : undefined
        const g: unknown = pd?.configurable ? pd.get : null
        void (p && isFn(g) && def(p, k, { ...pd, get: after(g, cb) }))
      }
      // Guard same-origin child windows synchronously before SharedWorker is captured.
      const open: unknown = c.open
      void (isFn(open) && def(c, 'open', descOf(after(open, guard, c))))
      wrapGet(c, 'frames', scan)
      for (const el of [c.HTMLIFrameElement, c.HTMLFrameElement, c.HTMLObjectElement]) {
        wrapGet(el?.prototype, 'contentWindow', guard)
        wrapGet(el?.prototype, 'contentDocument', (v) => guard(isObj(v) ? v.defaultView : null))
      }
      const [t, s] = ['append prepend replaceChildren', 'before after replaceWith']
      const elM = `${t} ${s} insertAdjacentElement insertAdjacentHTML setHTMLUnsafe innerHTML outerHTML`
      const muts: [Target | undefined, string][] = [
        [c.Node?.prototype, 'appendChild insertBefore replaceChild'],
        [c.Element?.prototype, elM],
        [c.Document?.prototype, `${t} write writeln setHTMLUnsafe`],
        [c.DocumentFragment?.prototype, t],
        [c.ShadowRoot?.prototype, `${t} setHTMLUnsafe innerHTML`],
        [c.CharacterData?.prototype, s],
        [c.Range?.prototype, 'insertNode surroundContents']
      ]
      for (const [p, ns] of muts) {
        for (const k of ns.split(' ')) {
          const pd = p ? nDesc(p, k) : undefined
          if (p && pd?.configurable) {
            const [set, val]: [unknown, unknown] = [pd.set, pd.value]
            void (isFn(set)
              ? def(p, k, { ...pd, set: run(set) })
              : isFn(val) && def(p, k, { ...pd, value: run(val) }))
          }
        }
      }
      const doc = c.document
      if (doc) {
        doc.addEventListener('load', () => scan(c), true)
        if (doc.readyState === 'loading' && typeof c.MutationObserver === 'function') {
          const mo = new c.MutationObserver(() => scan(c))
          mo.observe(doc, { childList: true, subtree: true })
          const onReady = () => (scan(c), mo.disconnect())
          doc.addEventListener('DOMContentLoaded', onReady, { once: true, capture: true })
        }
      }
      scan(c)
    } catch {}
  }
  guard(window)
}
