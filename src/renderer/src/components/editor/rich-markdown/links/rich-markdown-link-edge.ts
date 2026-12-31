import type { MarkType } from '@tiptap/pm/model'
import { type EditorState, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'

function isInLink({ doc, selection }: EditorState, link: MarkType): boolean {
  const { empty, $from, from, to } = selection
  return empty ? !!link.isInSet($from.marks()) : doc.rangeHasMark(from, to, link)
}

function leaveLinkAtEdge(state: EditorState, link: MarkType): Transaction | null {
  const { empty, $from } = state.selection
  const mark = empty && !state.storedMarks ? link.isInSet($from.marks()) : undefined
  if (
    !mark ||
    [$from.nodeBefore, $from.nodeAfter].every((node) => mark.isInSet(node?.marks ?? []))
  ) {
    return null
  }
  return state.tr.setStoredMarks(link.removeFromSet($from.marks()))
}

/** Text typed at a link's edge stays out of it, unless it replaces or continues the label being edited. */
export function createRichMarkdownLinkEdgePlugin(link: MarkType): Plugin {
  return new Plugin({
    key: new PluginKey('richMarkdownLinkEdge'),
    appendTransaction: (transactions, oldState, state) => {
      const edited = transactions.some(({ docChanged }) => docChanged)
      if (!edited && !transactions.some(({ selectionSet }) => selectionSet)) {
        return null
      }
      // Stored marks would end an active IME composition.
      if (transactions.some((transaction) => transaction.getMeta('composition'))) {
        return null
      }
      return edited && isInLink(oldState, link) ? null : leaveLinkAtEdge(state, link)
    },
    props: {
      handleDOMEvents: {
        // A caret already at a link that starts the file has not moved there.
        focus: (view) => {
          const leave = view.editable && leaveLinkAtEdge(view.state, link)
          if (leave) {
            view.dispatch(leave)
          }
          return false
        }
      }
    }
  })
}
