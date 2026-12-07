import type { BrowserGuestNoOpenerNavigation } from '../../../shared/browser/guest-lifecycle/browser-guest-noopener-navigation'

const SAME_FRAME_TARGETS = new Set(['_self', '_parent', '_top'])

const hasRelToken = (relValue: string | null | undefined, token: string): boolean =>
  Boolean(
    relValue
      ?.toLowerCase()
      .split(/[\t\n\f\r ]+/)
      .includes(token)
  )

function resolveTarget(explicitTarget: string | null | undefined, doc: Document): string {
  return (
    explicitTarget?.trim() ||
    doc.querySelector('base[target]')?.getAttribute('target')?.trim() ||
    ''
  )
}

function suppressesOpener(target: string, rel: string | null | undefined): boolean {
  if (!target || SAME_FRAME_TARGETS.has(target.toLowerCase())) {
    return false
  }
  if (hasRelToken(rel, 'noopener') || hasRelToken(rel, 'noreferrer')) {
    return true
  }
  return target.toLowerCase() === '_blank' && !hasRelToken(rel, 'opener')
}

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
  const onClick = (event: MouseEvent): void => {
    if (
      event.defaultPrevented ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    ) {
      return
    }
    const path = typeof event.composedPath === 'function' ? event.composedPath() : [event.target]
    for (const node of path) {
      if (node instanceof HTMLAnchorElement || node instanceof HTMLAreaElement) {
        if (!node.href || node.hasAttribute('download')) {
          return
        }
        const target = resolveTarget(node.target, node.ownerDocument ?? document)
        if (suppressesOpener(target, node.rel)) {
          send({
            kind: 'link',
            url: node.href,
            suppressReferrer: hasRelToken(node.rel, 'noreferrer')
          })
        }
        return
      }
    }
  }

  const onSubmit = (event: SubmitEvent): void => {
    if (event.defaultPrevented || !(event.target instanceof HTMLFormElement)) {
      return
    }
    const form = event.target
    const doc = form.ownerDocument ?? document
    const submitter = event.submitter instanceof HTMLElement ? event.submitter : null
    const target = resolveTarget(submitter?.getAttribute('formtarget') || form.target, doc)
    const rel = form.getAttribute('rel')
    if (!suppressesOpener(target, rel)) {
      return
    }
    send({
      kind: 'form',
      url: resolveActionUrl(
        submitter?.getAttribute('formaction') || form.getAttribute('action'),
        doc
      ),
      suppressReferrer: hasRelToken(rel, 'noreferrer')
    })
  }

  // Bubble phase runs after page listeners so event.preventDefault() + window.open() keeps its opener.
  window.addEventListener('click', onClick, false)
  window.addEventListener('submit', onSubmit, false)
}
