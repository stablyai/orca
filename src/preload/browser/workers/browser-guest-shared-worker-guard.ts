/** Blocks SharedWorker in isolated browsing contexts once the partition is marked is_guest=true (#56961). */
export function installBrowserGuestSharedWorkerGuard(isBlocked: () => boolean): void {
  type PolicyDoc = Document & { featurePolicy?: { allowsFeature?: (f: string) => boolean } }
  type GuardWin = Window & typeof globalThis
  type Obj = Record<PropertyKey, unknown>
  type Target = GuardWin | Node | Range | SharedWorker | CustomElementRegistry | Obj
  type Fn = (...a: unknown[]) => unknown
  type Apply = ProxyHandler<Fn>['apply']
  const [MARKER, SEL] = [Symbol.for('orca.browserGuestSharedWorkerGuard'), 'iframe,frame,object']
  const TAG = /<(?:iframe|frame|object)\b/i
  const CE =
    'connected disconnected adopted connectedMove attributeChanged formAssociated formDisabled formReset formStateRestore'
  const { defineProperty: nDef, getOwnPropertyDescriptor: nDesc } = Object
  const { apply: nApply, construct: nConstruct, get: nGet } = Reflect
  const [nOwn, nProxy, nPush, nEach] = [Object.getOwnPropertyNames, Proxy, [].push, [].forEach]
  const wrapped = new WeakSet<Fn>()
  const isObj = (v: unknown): v is Obj => !!v && typeof v === 'object'
  const isFn = (v: unknown): v is Fn => typeof v === 'function'
  const isWin = (v: unknown): v is GuardWin => isObj(v) && 'frames' in v
  const descOf = (value: unknown) => ({ configurable: true, writable: true, value })
  const tap = <T>(v: T, cb: (x: unknown) => void): T => (cb(v), v)
  const safe = <T>(fn: () => T, fb?: T): T | undefined => {
    try {
      return fn()
    } catch {
      return fb
    }
  }
  const def = (t: Target, p: PropertyKey, d: PropertyDescriptor) => !!safe(() => (nDef(t, p, d), 1))
  const pol = (d: Document | null | undefined): d is PolicyDoc => Boolean(d && 'featurePolicy' in d)
  const fp = (d: Document | null) =>
    pol(d) && d.featurePolicy?.allowsFeature?.('cross-origin-isolated') === false
  const iso = (t: Window) => t.crossOriginIsolated || fp(t.document)
  if (safe(() => !iso(window) && !(window.top && window.top !== window && iso(window.top)))) {
    return
  }
  const guard = (c: unknown): void => {
    safe(() => {
      if (!isWin(c) || nDesc(c, MARKER)?.value || !isFn(c.SharedWorker)) {
        return
      }
      const [SW, Err] = [c.SharedWorker, c.DOMException ?? DOMException]
      const sw = new nProxy(SW, {
        construct: (t, a, nt) => {
          if (safe(() => isBlocked() === true, true)) {
            throw new Err('SharedWorker unavailable after noopener popup.', 'SecurityError')
          }
          return nConstruct(t, a, nt)
        }
      })
      const desc = descOf(sw)
      void (SW.prototype && def(SW.prototype, 'constructor', desc), def(c, MARKER, { value: true }))
      safe(() => !def(c, 'SharedWorker', desc) && (c.SharedWorker = sw))
      const [getLen, elQsa] = [nDesc(c, 'length')?.get, c.Element?.prototype.querySelectorAll]
      const dfQsa = c.DocumentFragment?.prototype.querySelectorAll
      const scan = (w: unknown) =>
        safe(() => {
          const n = isWin(w) ? Number(w === c && getLen ? nApply(getLen, c, []) : w.length) : 0
          for (let i = 0; isWin(w) && i < n; i++) {
            guard(w[i])
          }
        })
      const add = (n: unknown, out: unknown[]) => {
        if (isObj(n) && 'contentWindow' in n) {
          out.push(n)
        } else if (isObj(n) && Number(n.childElementCount) > 0) {
          const q = n.nodeType === 1 ? elQsa : n.nodeType === 11 ? dfQsa : null
          void (typeof q === 'function' && nApply(nPush, out, nApply(q, n, [SEL])))
        }
      }
      const scanTarget = (t: unknown) =>
        safe(() => {
          scan(c)
          const src = isObj(t) && 'commonAncestorContainer' in t ? t.commonAncestorContainer : t
          const doc = (isObj(src) && src.ownerDocument) || src
          void (isObj(doc) && doc.defaultView && doc.defaultView !== c && scan(doc.defaultView))
        })
      const cbH: ProxyHandler<Fn> = { apply: (t, s, a) => (scanTarget(s), nApply(t, s, a)) }
      const wrap = (p: Target | undefined, k: string, apply: Apply, get?: 1) => {
        const pd = p ? nDesc(p, k) : undefined
        const f: unknown = pd?.configurable ? (get ? pd.get : (pd.set ?? pd.value)) : null
        const slot = get ? 'get' : pd?.set ? 'set' : 'value'
        void (p && isFn(f) && def(p, k, { ...pd, [slot]: new nProxy(f, { apply }) }))
      }
      const guardEl = (el: unknown) => isObj(el) && guard(el.contentWindow)
      const run =
        (k: string): Apply =>
        (t, self, a) => {
          const fs: unknown[] = []
          const dst = safe(() => {
            if (!k.includes('HTML')) {
              const one = k === 'insertBefore' || k === 'replaceChild'
              return (nApply(nEach, one ? [a[0]] : a, [(x: unknown) => add(x, fs)]), 0)
            }
            const [adj, raw] = [k === 'insertAdjacentHTML', a[k === 'insertAdjacentHTML' ? 1 : 0]]
            const up = (k === 'outerHTML' || adj) && isObj(self) && self.parentNode
            return typeof raw !== 'string' || TAG.test(raw) ? up || self : 0
          })
          try {
            return nApply(t, self, a)
          } finally {
            scanTarget(self)
            safe(() => (dst && add(dst, fs), nApply(nEach, fs, [guardEl])))
          }
        }
      // Guard same-origin child windows synchronously before SharedWorker is captured.
      wrap(c, 'open', (t, s, a) => tap(nApply(t, s ?? c, a), guard))
      wrap(c, 'frames', (t, s, a) => tap(nApply(t, s, a), scan), 1)
      const docWin = (v: unknown) => guard(isObj(v) ? v.defaultView : null)
      for (const el of [c.HTMLIFrameElement, c.HTMLFrameElement, c.HTMLObjectElement]) {
        wrap(el?.prototype, 'contentWindow', (t, s, a) => tap(nApply(t, s, a), guard), 1)
        wrap(el?.prototype, 'contentDocument', (t, s, a) => tap(nApply(t, s, a), docWin), 1)
      }
      const [ceMap, ceUnmap] = [new WeakMap<Fn, Fn>(), new WeakMap<Fn, Fn>()]
      const mapFn = <T>(m: WeakMap<Fn, Fn>, v: T): T | Fn => (isFn(v) ? (m.get(v) ?? v) : v)
      const elH: ProxyHandler<Fn> = {
        construct: (t, a, nt) => tap(nConstruct(t, a, mapFn(ceMap, nt)), scanTarget)
      }
      for (const k of nOwn(c)) {
        const C = /^HTML.*Element$/.test(k) ? nDesc(c, k)?.value : null
        const d = isFn(C) ? descOf(new nProxy(C, elH)) : null
        void (d && isFn(C) && (C.prototype && def(C.prototype, 'constructor', d), def(c, k, d)))
      }
      const [cer, unmap] = [c.CustomElementRegistry?.prototype, (v: unknown) => mapFn(ceUnmap, v)]
      wrap(cer, 'define', (t, s, a) => {
        const ctor = a[1]
        if (!isFn(ctor)) {
          return nApply(t, s, a)
        }
        const prev = ceMap.get(ctor)
        const wCtor: Fn =
          prev ??
          new nProxy(ctor, {
            get: (tg, p, r) => nGet(tg, p, r === wCtor ? tg : r),
            construct: (tg, args, nt) => (scan(c), nConstruct(tg, args, mapFn(ceUnmap, nt)))
          })
        if (!prev) {
          safe(() => {
            const p = isObj(ctor.prototype) ? ctor.prototype : null
            for (const k of p ? CE.split(' ') : []) {
              const cb = p?.[`${k}Callback`]
              const w = p && isFn(cb) && !wrapped.has(cb) ? new nProxy(cb, cbH) : null
              void (w && p && (wrapped.add(w), def(p, `${k}Callback`, descOf(w))))
            }
          })
          void (ceMap.set(ctor, wCtor), ceUnmap.set(wCtor, ctor))
        }
        try {
          return nApply(t, s, a.length > 2 ? [a[0], wCtor, a[2]] : [a[0], wCtor])
        } catch (e) {
          void (!prev && (ceMap.delete(ctor), ceUnmap.delete(wCtor)))
          throw e
        }
      })
      wrap(cer, 'get', (t, s, a) => unmap(nApply(t, s, a)))
      wrap(cer, 'getName', (t, s, a) => nApply(t, s, a.length ? [mapFn(ceMap, a[0])] : a))
      wrap(cer, 'whenDefined', (t, s, a) => {
        const p: unknown = nApply(t, s, a)
        return isObj(p) && isFn(p.then) ? nApply(p.then, p, [unmap]) : p
      })
      const [t, s] = ['append prepend replaceChildren', 'before after replaceWith']
      const elM = `${t} ${s} insertAdjacentElement insertAdjacentHTML setHTMLUnsafe innerHTML outerHTML`
      const muts: [Target | undefined, string][] = [
        [c.Node?.prototype, 'appendChild insertBefore replaceChild'],
        [c.Element?.prototype, elM],
        [c.Document?.prototype, `${t} write writeln setHTMLUnsafe`],
        [c.DocumentFragment?.prototype, t],
        [c.ShadowRoot?.prototype, 'setHTMLUnsafe innerHTML'],
        [c.CharacterData?.prototype, s],
        [c.Range?.prototype, 'insertNode surroundContents']
      ]
      muts.forEach(([p, ns]) => ns.split(' ').forEach((k) => wrap(p, k, run(k))))
      const doc = c.document
      doc?.addEventListener('load', () => scan(c), true)
      if (doc?.readyState === 'loading' && isFn(c.MutationObserver)) {
        const mo = new c.MutationObserver(() => scan(c))
        const onReady = () => (scan(c), mo.disconnect())
        mo.observe(doc, { childList: true, subtree: true })
        doc.addEventListener('DOMContentLoaded', onReady, { once: true, capture: true })
      }
      scan(c)
    })
  }
  guard(window)
}
