import type { EditorView } from '@tiptap/pm/view'
import {
  openAppHttpLink,
  openUnhandledJiraIssueAnchor
} from '@/lib/browser/navigation/app-http-link-open'
import {
  createMarkdownLinkDomEventHandlers,
  getClickedLinkHref
} from '@/components/editor/rich-markdown/links/rich-markdown-link-dom-events'

function getComposerClickedHttpHref(view: EditorView, event: MouseEvent): string {
  const href = getClickedLinkHref(view, event)
  return /^https?:\/\//i.test(href) ? href : ''
}

export function createGitHubComposerLinkEventHandlers(onCloseLinkBubble: () => void) {
  const isMac = navigator.userAgent.includes('Mac')
  return createMarkdownLinkDomEventHandlers({
    isMac,
    isMiddleClickable: (view, event) => Boolean(getComposerClickedHttpHref(view, event)),
    handleClick: (view, _pos, event) => {
      const href = getComposerClickedHttpHref(view, event)
      if (!href) {
        return false
      }
      onCloseLinkBubble()
      openAppHttpLink(href, { event })
      return true
    },
    handleAuxClick: (view, event) => {
      if (event.defaultPrevented || event.button !== 1) {
        return false
      }
      const href = getComposerClickedHttpHref(view, event)
      if (!href) {
        // An image that failed to load shows its address as a plain link with no link mark.
        const anchor = event.target instanceof Element ? event.target.closest('a') : null
        if (anchor && view.dom.contains(anchor)) {
          openUnhandledJiraIssueAnchor(event, anchor)
        }
        return event.defaultPrevented
      }
      event.preventDefault()
      onCloseLinkBubble()
      openAppHttpLink(href, { destination: 'system' })
      return true
    }
  })
}
