import type { NodeViewRenderer } from '@tiptap/core'
import { parseToggleHeadingVariant } from './details-markdown-html'

/** Upstream's details node view with the toggle's heading variant kept in sync. */
export function wrapTopoDetailsNodeView(createParentView: NodeViewRenderer): NodeViewRenderer {
  return (props) => {
    const view = createParentView(props)
    const { dom } = view
    if (!(dom instanceof HTMLElement)) {
      return view
    }
    return {
      ...view,
      // Why: upstream renders HTMLAttributes only when the node view is created, so sync the variant in place.
      // Recreating the view instead would re-hide the reused content of an open toggle.
      update: (node, decorations, innerDecorations) => {
        if (!view.update?.(node, decorations, innerDecorations)) {
          return false
        }
        const variant = parseToggleHeadingVariant(node.attrs.variant)
        if (variant) {
          dom.setAttribute('data-topo-toggle', variant)
        } else {
          dom.removeAttribute('data-topo-toggle')
        }
        return true
      }
    }
  }
}
