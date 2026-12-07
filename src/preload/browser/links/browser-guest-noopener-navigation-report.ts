import type { BrowserGuestNoOpenerNavigation } from '../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'

const SAME = new Set(['_self', '_parent', '_top'])
const tok = (v: string | null | undefined, t: string): boolean => {
  return Boolean(
    v
      ?.toLowerCase()
      .split(/[\t\n\f\r ]+/)
      .includes(t)
  )
}
const targetOf = (raw: string | null | undefined, doc: Document): string =>
  raw?.trim() || doc.querySelector('base[target]')?.getAttribute('target')?.trim() || ''

/** Reports unprevented noopener link/form navigations and sandboxed iframe hosts before Blink runs CreateNewWindow (#56961). */
export function installBrowserGuestNoOpenerNavigationReport(
  send: (report: BrowserGuestNoOpenerNavigation | null) => void
): void {
  let latestId = 0
  const selfSandboxed = (): boolean => {
    try {
      for (let w: Window | null = window; w; w = w.parent === w ? null : w.parent) {
        const sb = w.frameElement?.getAttribute('sandbox')
        if (typeof sb === 'string' && !tok(sb, 'allow-popups-to-escape-sandbox')) {
          return true
        }
      }
    } catch {}
    return false
  }
  const emit = (
    e: Event,
    kind: 'link' | 'form',
    url: string,
    target: string,
    rel: string | null
  ) => {
    const low = target.toLowerCase()
    const ok =
      Boolean(target && !SAME.has(low)) &&
      (tok(rel, 'noopener') || tok(rel, 'noreferrer') || (low === '_blank' && !tok(rel, 'opener')))
    if (!ok) {
      return
    }
    const id = ++latestId
    const sb = selfSandboxed() ? { sandboxed: true } : {}
    send({ kind, url, target, suppressReferrer: tok(rel, 'noreferrer'), ...sb })
    queueMicrotask(() => void (e.defaultPrevented && id === latestId && send(null)))
  }
  // Step along the bubble tail so our window listener arms after target/ancestor/document listeners.
  const defer = <K extends 'click' | 'submit'>(t: K, fn: (e: WindowEventMap[K]) => void): void =>
    window.addEventListener(
      t,
      (cap) => {
        if (!cap.bubbles) {
          return
        }
        const path = typeof cap.composedPath === 'function' ? cap.composedPath() : []
        const i = path.indexOf(document)
        const tgts: EventTarget[] = [
          ...(i > 0 ? [path[i - 1]] : []),
          ...(i !== -1 ? [document] : []),
          window
        ]
        const arm = (idx: number): void => {
          const tgt = tgts[idx]
          const onB = (e: Event): void => {
            if (e !== cap) {
              return
            }
            clearTimeout(tm)
            tgt.removeEventListener(t, onB, false)
            return idx + 1 < tgts.length ? arm(idx + 1) : fn(cap)
          }
          const tm = setTimeout(() => tgt.removeEventListener(t, onB, false), 0)
          tgt.addEventListener(t, onB, false)
        }
        arm(0)
      },
      true
    )
  defer('click', (e) => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return
    }
    for (const n of typeof e.composedPath === 'function' ? e.composedPath() : [e.target]) {
      if (n instanceof HTMLAnchorElement || n instanceof HTMLAreaElement) {
        const d = n.ownerDocument ?? document
        const tgt = n.href && !n.hasAttribute('download') ? targetOf(n.target, d) : ''
        return emit(e, 'link', n.href, tgt, n.rel)
      }
    }
  })
  defer('submit', (e) => {
    if (!e.isTrusted || e.defaultPrevented || !(e.target instanceof HTMLFormElement)) {
      return
    }
    const form = e.target
    const doc = form.ownerDocument ?? document
    const sub = e.submitter instanceof HTMLElement ? e.submitter : null
    const a = (k: string) =>
      sub?.hasAttribute(`form${k}`) ? sub.getAttribute(`form${k}`) : form.getAttribute(k)
    const m = (a('method') || '').trim().toLowerCase()
    const tgt = m === 'dialog' || m === 'post' ? '' : targetOf(a('target'), doc)
    const raw = a('action')?.trim()
    let url = raw ?? ''
    try {
      url = new URL(raw || doc.URL, doc.baseURI).href
    } catch {}
    emit(e, 'form', url, tgt, form.getAttribute('rel'))
  })

  // Track iframe[sandbox] hosts so direct noopener popups never drop unescaped iframe sandbox flags.
  const everRestricted = new WeakSet<Element>()
  const iframes = document.getElementsByTagName('iframe')
  let [hostRestricted, lastRestricted, lastSafe] = [false, false, 0]
  const scan = (force = false): void => {
    if (!force && iframes.length === 0 && lastSafe === 0 && !lastRestricted) {
      return
    }
    let safeOpaque = 0
    for (const el of iframes) {
      const sb = el.getAttribute('sandbox')
      if (sb !== null) {
        if (tok(sb, 'allow-popups') && !tok(sb, 'allow-popups-to-escape-sandbox')) {
          everRestricted.add(el)
          hostRestricted = true
        } else if (!everRestricted.has(el) && !tok(sb, 'allow-same-origin')) {
          safeOpaque += 1
        }
      }
    }
    if (force || hostRestricted !== lastRestricted || safeOpaque !== lastSafe) {
      ;[lastRestricted, lastSafe] = [hostRestricted, safeOpaque]
      send({ kind: 'sandbox', restricted: hostRestricted, safeOpaque })
    }
  }
  const moOpts = { childList: true, subtree: true, attributes: true, attributeFilter: ['sandbox'] }
  if (typeof MutationObserver === 'function') {
    new MutationObserver(() => scan()).observe(document, moOpts)
  }
  scan()
  const reset = { kind: 'sandbox' as const, restricted: false, safeOpaque: -1 }
  window.addEventListener('pagehide', () => void ((lastRestricted || lastSafe > 0) && send(reset)))
  const onShow = (e: PageTransitionEvent) =>
    void (e.persisted && (hostRestricted || lastSafe > 0) && scan(true))
  window.addEventListener('pageshow', onShow)
}
