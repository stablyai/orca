import type { BrowserGuestNoOpenerNavigation } from '../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'

const SAME_FRAME_TARGETS = new Set(['_self', '_parent', '_top'])
const hasRelToken = (rel: string | null | undefined, token: string): boolean =>
  !!rel &&
  rel
    .toLowerCase()
    .split(/[\t\n\f\r ]+/)
    .includes(token)
const resolveTarget = (explicit: string | null | undefined, doc: Document): string =>
  explicit?.trim() || doc.querySelector('base[target]')?.getAttribute('target')?.trim() || ''
const suppressesOpener = (target: string, rel: string | null | undefined): boolean =>
  Boolean(target && !SAME_FRAME_TARGETS.has(target.toLowerCase())) &&
  (hasRelToken(rel, 'noopener') ||
    hasRelToken(rel, 'noreferrer') ||
    (target.toLowerCase() === '_blank' && !hasRelToken(rel, 'opener')))

function resolveActionUrl(raw: string | null | undefined, doc: Document): string {
  const trimmed = raw?.trim()
  try {
    return new URL(trimmed || doc.URL, doc.baseURI).href
  } catch {
    return trimmed ?? ''
  }
}

/** Reports unprevented noopener link/form navigations before Blink runs CreateNewWindow (#56961). */
export function installBrowserGuestNoOpenerNavigationReport(
  send: (report: BrowserGuestNoOpenerNavigation | null) => void
): void {
  let latestId = 0
  const emit = (e: Event, report: BrowserGuestNoOpenerNavigation): void => {
    const id = ++latestId
    send(report)
    queueMicrotask(() => {
      if (e.defaultPrevented && id === latestId) {
        send(null)
      }
    })
  }
  const onClick = (e: MouseEvent): void => {
    if (e.defaultPrevented || e.button !== 0 || e.metaKey || e.ctrlKey || e.shiftKey || e.altKey) {
      return
    }
    const path = typeof e.composedPath === 'function' ? e.composedPath() : [e.target]
    for (const node of path) {
      if (node instanceof HTMLAnchorElement || node instanceof HTMLAreaElement) {
        const target =
          node.href && !node.hasAttribute('download')
            ? resolveTarget(node.target, node.ownerDocument ?? document)
            : ''
        if (suppressesOpener(target, node.rel)) {
          const suppressReferrer = hasRelToken(node.rel, 'noreferrer')
          emit(e, { kind: 'link', url: node.href, target, suppressReferrer })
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
    const attr = (k: string): string | null => sub?.getAttribute(`form${k}`) || form.getAttribute(k)
    const method = (attr('method') || '').trim().toLowerCase()
    const target =
      method === 'dialog' || method === 'post' ? '' : resolveTarget(attr('target'), doc)
    const rel = form.getAttribute('rel')
    if (suppressesOpener(target, rel)) {
      const url = resolveActionUrl(attr('action'), doc)
      emit(e, { kind: 'form', url, target, suppressReferrer: hasRelToken(rel, 'noreferrer') })
    }
  }
  // Step along the bubble tail so our window listener arms after target/ancestor/document listeners.
  const defer = <K extends 'click' | 'submit'>(t: K, fn: (e: WindowEventMap[K]) => void): void => {
    window.addEventListener(
      t,
      (captured) => {
        if (!captured.bubbles) {
          return
        }
        const path = typeof captured.composedPath === 'function' ? captured.composedPath() : []
        const docIdx = path.indexOf(document)
        const targets: EventTarget[] = [
          ...(docIdx > 0 ? [path[docIdx - 1]] : []),
          ...(docIdx !== -1 ? [document] : []),
          window
        ]
        const arm = (idx: number): void => {
          const target = targets[idx]
          const onBubble = (e: Event): void => {
            if (e !== captured) {
              return
            }
            clearTimeout(cleanup)
            target.removeEventListener(t, onBubble, false)
            return idx + 1 < targets.length ? arm(idx + 1) : fn(captured)
          }
          const cleanup = setTimeout(() => target.removeEventListener(t, onBubble, false), 0)
          target.addEventListener(t, onBubble, false)
        }
        arm(0)
      },
      true
    )
  }
  defer('click', onClick)
  defer('submit', onSubmit)
}
