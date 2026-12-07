import type { BrowserGuestNoOpenerNavigation } from '../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'

const SAME_FRAME_TARGETS = new Set(['_self', '_parent', '_top'])

const hasRelToken = (rel: string | null | undefined, token: string): boolean =>
  rel
    ? rel
        .toLowerCase()
        .split(/[\t\n\f\r ]+/)
        .includes(token)
    : false

const resolveTarget = (explicit: string | null | undefined, doc: Document): string =>
  explicit?.trim() || doc.querySelector('base[target]')?.getAttribute('target')?.trim() || ''

const suppressesOpener = (target: string, rel: string | null | undefined): boolean =>
  Boolean(target && !SAME_FRAME_TARGETS.has(target.toLowerCase())) &&
  (hasRelToken(rel, 'noopener') ||
    hasRelToken(rel, 'noreferrer') ||
    (target.toLowerCase() === '_blank' && !hasRelToken(rel, 'opener')))

function resolveActionUrl(rawAction: string | null | undefined, doc: Document): string {
  const trimmed = rawAction?.trim()
  try {
    return new URL(trimmed || doc.URL, doc.baseURI).href
  } catch {
    return trimmed ?? ''
  }
}

/** Reports unprevented noopener link/form navigations before Blink runs CreateNewWindow (#56961). */
export function installBrowserGuestNoOpenerNavigationReport(
  send: (report: BrowserGuestNoOpenerNavigation) => void
): void {
  const onClick = (e: MouseEvent): void => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return
    }
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target]
    for (const node of path) {
      if (node instanceof HTMLAnchorElement || node instanceof HTMLAreaElement) {
        if (!node.href || node.hasAttribute('download')) {
          return
        }
        const target = resolveTarget(node.target, node.ownerDocument ?? document)
        if (suppressesOpener(target, node.rel)) {
          const suppressReferrer = hasRelToken(node.rel, 'noreferrer')
          send({ kind: 'link', url: node.href, target, suppressReferrer })
        }
        return
      }
    }
  }

  const onSubmit = (e: SubmitEvent): void => {
    if (e.defaultPrevented || !(e.target instanceof HTMLFormElement)) {
      return
    }
    const form = e.target
    const doc = form.ownerDocument ?? document
    const sub = e.submitter instanceof HTMLElement ? e.submitter : null
    const rawMethod = sub?.getAttribute('formmethod') || form.getAttribute('method') || form.method
    const method = (rawMethod || '').trim().toLowerCase()
    if (method === 'dialog' || method === 'post') {
      return
    }
    const target = resolveTarget(sub?.getAttribute('formtarget') || form.target, doc)
    const rel = form.getAttribute('rel')
    if (!suppressesOpener(target, rel)) {
      return
    }
    const url = resolveActionUrl(
      sub?.getAttribute('formaction') || form.getAttribute('action'),
      doc
    )
    send({ kind: 'form', url, target, suppressReferrer: hasRelToken(rel, 'noreferrer') })
  }

  // Arm bubble listener during capture so it runs after page window bubble listeners, before CreateNewWindow.
  const defer = <K extends 'click' | 'submit'>(t: K, fn: (e: WindowEventMap[K]) => void): void => {
    window.addEventListener(
      t,
      (captured) => {
        if (!captured.bubbles) {
          return
        }
        const onBubble = (e: WindowEventMap[K]): void => {
          if (e === captured) {
            clearTimeout(cleanup)
            window.removeEventListener(t, onBubble, false)
            fn(e)
          }
        }
        const cleanup = setTimeout(() => window.removeEventListener(t, onBubble, false), 0)
        window.addEventListener(t, onBubble, false)
      },
      true
    )
  }
  defer('click', onClick)
  defer('submit', onSubmit)
}
