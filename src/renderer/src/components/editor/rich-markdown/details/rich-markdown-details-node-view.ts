import type { NodeViewRenderer } from '@tiptap/core'
import { Details, type DetailsOptions } from '@tiptap/extension-details'
import { parseToggleHeadingVariant } from './details-markdown-html'

type NodeViewContext = ThisParameterType<NonNullable<typeof Details.config.addNodeView>>

/** Upstream's details node view with the toggle's heading variant kept through toggles and updates. */
export function createOrcaDetailsNodeView(context: NodeViewContext): NodeViewRenderer | null {
  const { editor, type } = context
  const options: DetailsOptions = {
    ...context.options,
    // Why: upstream saves a toggle with only `open`, dropping the variant, so an editable toggle is saved below.
    get persist() {
      return !editor.isEditable
    }
  }
  const createView = Details.config.addNodeView?.call({ ...context, options })
  if (!createView) {
    return null
  }
  return (props) => {
    const view = createView(props)
    const { dom } = view
    if (!(dom instanceof HTMLElement)) {
      return view
    }
    dom.querySelector(':scope > button')?.addEventListener('click', () => {
      if (!editor.isEditable) {
        return
      }
      const { from, to } = editor.state.selection
      editor
        .chain()
        .command(({ tr }) => {
          const pos = props.getPos()
          const node = pos === undefined ? null : tr.doc.nodeAt(pos)
          if (pos === undefined || node?.type !== type) {
            return false
          }
          tr.setNodeMarkup(pos, undefined, { ...node.attrs, open: !node.attrs.open })
          return true
        })
        .setTextSelection({ from, to })
        .run()
    })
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
          dom.setAttribute('data-orca-toggle', variant)
        } else {
          dom.removeAttribute('data-orca-toggle')
        }
        return true
      }
    }
  }
}
