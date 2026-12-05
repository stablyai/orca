import { Extension } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import {
  classifyMarkdownLines,
  listItemIndent,
  markdownLineContinuation,
  type MarkdownSourceLine
} from './native-chat-markdown-source-lines'
import './native-chat-prompt-markdown-source.css'

const key = new PluginKey<DecorationSet>('nativeChatPromptMarkdownSource')

// A reference pill is a leaf with no text. Reading it as a non-space placeholder keeps the line
// classified from what the user sees: "-" + pill + " item" is not a list item.
const INLINE_LEAF_PLACEHOLDER = '￼'

function markdownSourceText(node: ProseMirrorNode): string {
  return node.textBetween(0, node.content.size, undefined, INLINE_LEAF_PLACEHOLDER)
}

function lineClasses(roles: readonly MarkdownSourceLine[], index: number): string | null {
  const role = roles[index]
  switch (role.kind) {
    case 'heading':
      return `nc-md-heading nc-md-h${role.level}`
    case 'listItem':
      return 'nc-md-list'
    case 'fence':
      return 'nc-md-code nc-md-fence'
    case 'code':
      return 'nc-md-code'
    case 'tableRow': {
      const header = roles[index - 1]?.kind !== 'tableRow' && !role.separator
      return [
        'nc-md-table',
        role.separator ? 'nc-md-table-separator' : '',
        header ? 'nc-md-table-header' : ''
      ]
        .filter(Boolean)
        .join(' ')
    }
    case 'text':
      return null
  }
}

function markdownSourceDecorations(doc: ProseMirrorNode): DecorationSet {
  const blocks: { node: ProseMirrorNode; pos: number }[] = []
  doc.forEach((node, pos) => blocks.push({ node, pos }))
  const roles = classifyMarkdownLines(blocks.map(({ node }) => markdownSourceText(node)))
  const decorations = blocks.flatMap(({ node, pos }, index): Decoration[] => {
    const classes = lineClasses(roles, index)
    if (classes === null) {
      return []
    }
    const found: Decoration[] = [Decoration.node(pos, pos + node.nodeSize, { class: classes })]
    const role = roles[index]
    const markerLength = role.kind === 'heading' || role.kind === 'listItem' ? role.markerLength : 0
    if (markerLength > 0) {
      found.push(Decoration.inline(pos + 1, pos + 1 + markerLength, { class: 'nc-md-syntax' }))
    }
    return found
  })
  return DecorationSet.create(doc, decorations)
}

function continueMarkdownLine(view: EditorView): boolean {
  const { state } = view
  const { selection } = state
  if (!selection.empty || selection.$from.depth !== 1) {
    return false
  }
  const { $from } = selection
  if ($from.parentOffset !== $from.parent.content.size) {
    return false
  }
  const lines: string[] = []
  state.doc.forEach((node) => lines.push(markdownSourceText(node)))
  // A reference pill is content with no text, so a list item holding one is not empty.
  const lineHasInlineContent = $from.parent.content.size !== $from.parent.textContent.length
  const plan = markdownLineContinuation(lines, $from.index(0), lineHasInlineContent)
  if (plan.kind === 'none') {
    return false
  }
  if (plan.kind === 'clearMarker') {
    view.dispatch(state.tr.delete($from.start(), $from.end()).scrollIntoView())
    return true
  }
  const { schema } = state
  const paragraphs = plan.lines.map((text) =>
    schema.nodes.paragraph.create(null, text ? schema.text(text) : null)
  )
  const after = $from.after()
  const tr = state.tr.insert(after, paragraphs)
  // Paragraph content starts one position inside each paragraph's opening token.
  let caret = after + 1
  for (let index = 0; index < plan.caretLine; index++) {
    caret += paragraphs[index].nodeSize
  }
  caret += plan.caretColumn
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, caret)).scrollIntoView())
  return true
}

/** Tab or Shift+Tab on a list item moves it one level; elsewhere they keep their focus behaviour. */
function indentListItem(view: EditorView, direction: 'in' | 'out'): boolean {
  const { state } = view
  const { selection } = state
  if (!selection.empty || selection.$from.depth !== 1) {
    return false
  }
  const { $from } = selection
  const lines: string[] = []
  state.doc.forEach((node) => lines.push(markdownSourceText(node)))
  const plan = listItemIndent(lines, $from.index(0), direction)
  if (plan === null) {
    return false
  }
  if (plan.insert === '' && plan.remove === '') {
    return true
  }
  const start = $from.start()
  let tr = state.tr
  if (plan.remove !== '') {
    // Only the leading text of the line's first text run can go; a pill in front of it leaves the line as it is.
    const first = $from.parent.firstChild
    if (first?.text === undefined || !first.text.startsWith(plan.remove)) {
      return true
    }
    tr = tr.delete(start, start + plan.remove.length)
  }
  if (plan.insert !== '') {
    tr = tr.insert(start, state.schema.text(plan.insert))
  }
  const delta = plan.insert.length - plan.remove.length
  const caret = Math.max(start, $from.pos + delta)
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, caret)).scrollIntoView())
  return true
}

/** Markdown in the composer is shown while typing; the text sent stays the markdown source. */
export const NativeChatPromptMarkdownSource = Extension.create({
  name: 'nativeChatPromptMarkdownSource',
  // Ahead of StarterKit's Shift+Enter hard break, which runs only where no line continues.
  priority: 1000,
  addKeyboardShortcuts() {
    return {
      'Shift-Enter': () => continueMarkdownLine(this.editor.view)
    }
  },
  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_, { doc }) => markdownSourceDecorations(doc),
          apply: (tr, previous) => {
            if (tr.getMeta(key) === true) {
              return markdownSourceDecorations(tr.doc)
            }
            if (!tr.docChanged) {
              return previous
            }
            // Redecorating mid-composition re-renders the IME's text node; rebuild once it ends.
            if (tr.getMeta('composition') !== undefined) {
              return previous.map(tr.mapping, tr.doc)
            }
            return markdownSourceDecorations(tr.doc)
          }
        },
        props: {
          decorations: (state) => key.getState(state),
          // The composer's capture keydown runs first; a picker or suggestion that took Tab has set defaultPrevented.
          handleKeyDown: (view, event) => {
            if (event.key !== 'Tab' || event.defaultPrevented || event.isComposing) {
              return false
            }
            if (event.ctrlKey || event.metaKey || event.altKey) {
              return false
            }
            return indentListItem(view, event.shiftKey ? 'out' : 'in')
          },
          handleDOMEvents: {
            compositionend: (view) => {
              setTimeout(() => {
                if (!view.isDestroyed && !view.composing) {
                  view.dispatch(view.state.tr.setMeta(key, true).setMeta('addToHistory', false))
                }
              })
              return false
            }
          }
        }
      })
    ]
  }
})
