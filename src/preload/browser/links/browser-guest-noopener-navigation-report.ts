import type { BrowserGuestNoOpenerNavigation } from '../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'

const SAME = new Set(['_self', '_parent', '_top'])
const tok = (v: string | null | undefined, t: string): boolean =>
  Boolean(v && new RegExp(`(?:^|[\\t\\n\\f\\r ])${t}(?:$|[\\t\\n\\f\\r ])`, 'i').test(v))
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
  const emit = (e: Event, kind: 'link' | 'form', url: string, tgt: string, rel: string | null) => {
    const low = tgt.toLowerCase()
    const ok =
      Boolean(tgt && !SAME.has(low)) &&
      (tok(rel, 'noopener') || tok(rel, 'noreferrer') || (low === '_blank' && !tok(rel, 'opener')))
    if (ok) {
      const id = ++latestId
      const sb = selfSandboxed() ? { sandboxed: true } : {}
      send({ kind, url, target: tgt, suppressReferrer: tok(rel, 'noreferrer'), ...sb })
      queueMicrotask(() => void (e.defaultPrevented && id === latestId && send(null)))
    }
  }
  const isLink = (n: EventTarget): n is HTMLAnchorElement | HTMLAreaElement =>
    n instanceof HTMLAnchorElement || n instanceof HTMLAreaElement
  // Step along composedPath so our listener runs last on each target and still fires if propagation stops.
  const defer = <K extends 'click' | 'submit'>(
    t: K,
    fn: (e: WindowEventMap[K], p: EventTarget[]) => void
  ) =>
    window.addEventListener(
      t,
      (cap) => {
        const path = typeof cap.composedPath === 'function' ? cap.composedPath() : []
        if (path.length >= 2) {
          const stops: [EventTarget, boolean][] = [
            ...path
              .slice(1, -1)
              .toReversed()
              .map((x): [EventTarget, boolean] => [x, true]),
            ...(cap.bubbles ? path : [path[0]]).map((x): [EventTarget, boolean] => [x, false])
          ]
          const arm = (idx: number): void => {
            const [tgt, capture] = stops[idx]
            const onStop = (e: Event): void => {
              if (e === cap) {
                clearTimeout(tm)
                tgt.removeEventListener(t, onStop, capture)
                void (cap.cancelBubble || idx + 1 >= stops.length ? fn(cap, path) : arm(idx + 1))
              }
            }
            const tm = setTimeout(() => tgt.removeEventListener(t, onStop, capture), 0)
            tgt.addEventListener(t, onStop, capture)
          }
          arm(0)
        }
      },
      true
    )
  defer('click', (e, p) => {
    const plain =
      !e.defaultPrevented && e.button === 0 && !e.metaKey && !e.ctrlKey && !e.shiftKey && !e.altKey
    const n = plain ? p.find(isLink) : undefined
    if (n) {
      const tgt =
        n.href && !n.hasAttribute('download') ? targetOf(n.target, n.ownerDocument ?? document) : ''
      emit(e, 'link', n.href, tgt, n.rel)
    }
  })
  defer('submit', (e) => {
    if (e.isTrusted && !e.defaultPrevented && e.target instanceof HTMLFormElement) {
      const form = e.target
      const doc = form.ownerDocument ?? document
      const sub = e.submitter instanceof HTMLElement ? e.submitter : null
      const a = (k: string) =>
        sub?.hasAttribute(`form${k}`) ? sub.getAttribute(`form${k}`) : form.getAttribute(k)
      const m = (a('method') || '').trim().toLowerCase()
      const tgt = m === 'dialog' || m === 'post' ? '' : targetOf(a('target'), doc)
      let url = a('action')?.trim() ?? ''
      try {
        url = new URL(url || doc.URL, doc.baseURI).href
      } catch {}
      emit(e, 'form', url, tgt, form.getAttribute('rel'))
    }
  })

  // Track iframe[sandbox] hosts so direct noopener popups never drop unescaped iframe sandbox flags.
  const everRestricted = new WeakSet<Element>()
  const iframes = document.getElementsByTagName('iframe')
  let [hostRestricted, lastRestricted, lastSafe] = [false, false, 0]
  const scan = (force = false): void => {
    if (force || iframes.length > 0 || lastSafe > 0 || lastRestricted) {
      let safeOpaque = 0
      for (const el of iframes) {
        const sb = el.getAttribute('sandbox')
        if (sb !== null && tok(sb, 'allow-popups') && !tok(sb, 'allow-popups-to-escape-sandbox')) {
          everRestricted.add(el)
          hostRestricted = true
        } else if (sb !== null && !everRestricted.has(el) && !tok(sb, 'allow-same-origin')) {
          safeOpaque += 1
        }
      }
      if (force || hostRestricted !== lastRestricted || safeOpaque !== lastSafe) {
        ;[lastRestricted, lastSafe] = [hostRestricted, safeOpaque]
        send({ kind: 'sandbox', restricted: hostRestricted, safeOpaque })
      }
    }
  }
  const moOpts = { childList: true, subtree: true, attributes: true, attributeFilter: ['sandbox'] }
  void (
    typeof MutationObserver === 'function' &&
    new MutationObserver(() => scan()).observe(document, moOpts)
  )
  scan()
  const reset = { kind: 'sandbox' as const, restricted: false, safeOpaque: -1 }
  window.addEventListener('pagehide', () => void ((lastRestricted || lastSafe > 0) && send(reset)))
  window.addEventListener(
    'pageshow',
    (e) => void (e.persisted && (hostRestricted || lastSafe > 0) && scan(true))
  )
}
