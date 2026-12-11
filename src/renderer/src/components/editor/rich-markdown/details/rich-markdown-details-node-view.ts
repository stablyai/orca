import type { NodeViewRenderer } from '@tiptap/core'
import { parseToggleHeadingVariant } from './details-markdown-html'

/** Upstream's details node view with the toggle's heading variant kept in sync. */
export function wrapOrcaDetailsNodeView(createParentView: NodeViewRenderer): NodeViewRenderer {
  return (props) => {
    const view = createParentView(props)
    const { dom } = view
    if (!(dom instanceof HTMLElement)) {
      return view
    }
    let latest = { node: props.node, decorations: props.decorations, inner: props.innerDecorations }
    if (props.node.attrs.open) {
      // Why: upstream flips an open toggle with a bare timer; an update landing before it would be undone.
      // Queued after upstream's timer, this re-applies the latest open state.
      setTimeout(() => {
        const isOpen = dom.classList.contains('is-open')
        if (isOpen !== Boolean(latest.node.attrs.open)) {
          view.update?.(latest.node, latest.decorations, latest.inner)
        }
      })
    }
    return {
      ...view,
      // Why: upstream renders HTMLAttributes only when the node view is created, so sync the variant in place.
      // Recreating the view instead would re-hide the reused content of an open toggle.
      update: (node, decorations, innerDecorations) => {
        if (!view.update?.(node, decorations, innerDecorations)) {
          return false
        }
        latest = { node, decorations, inner: innerDecorations }
        const variant = parseToggleHeadingVariant(node.attrs.variant)
        if (variant) {
          dom.setAttribute('data-orca-toggle', variant)
        } else {
          dom.removeAttribute('data-orca-toggle')
        }
        return true
      }
    }
  }
}
