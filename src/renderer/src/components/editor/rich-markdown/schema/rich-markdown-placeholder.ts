import { Extension, isNodeEmpty } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
import { Plugin, PluginKey, type EditorState } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

type RichMarkdownPlaceholderOptions = {
  placeholder: string | ((node: ProseMirrorNode, parent: ProseMirrorNode | null) => string)
}

// TipTap's nested placeholder maps old decorations, which can throw and leave undo stuck for good.
export const RichMarkdownPlaceholder = Extension.create<RichMarkdownPlaceholderOptions>({
  name: 'placeholder',
  addOptions() {
    return { placeholder: '' }
  },
  addProseMirrorPlugins() {
    const { editor, options } = this
    const key = new PluginKey<DecorationSet>('richMarkdownPlaceholder')

    const decorateCaretBlock = ({ doc, selection }: EditorState): DecorationSet => {
      const from = Math.max(0, selection.anchor - 1)
      const to = Math.min(doc.content.size, selection.anchor + 1)
      const decorations: Decoration[] = []
      doc.nodesBetween(from, to, (node, pos, parent) => {
        if (!node.isTextblock || !isNodeEmpty(node)) {
          return
        }
        const { placeholder } = options
        decorations.push(
          Decoration.node(pos, pos + node.nodeSize, {
            class: editor.isEmpty ? 'is-empty is-editor-empty' : 'is-empty',
            'data-placeholder':
              typeof placeholder === 'function' ? placeholder(node, parent) : placeholder
          })
        )
      })
      return DecorationSet.create(doc, decorations)
    }

    return [
      new Plugin<DecorationSet>({
        key,
        state: {
          init: (_, state) => decorateCaretBlock(state),
          apply: (transaction, previous, _, state) =>
            transaction.docChanged || transaction.selectionSet
              ? decorateCaretBlock(state)
              : previous
        },
        props: {
          decorations: (state) => (editor.isEditable ? key.getState(state) : DecorationSet.empty)
        }
      })
    ]
  }
})
