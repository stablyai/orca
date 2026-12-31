import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

/** Paragraphs collapse a trailing space, and after inline code Chrome then drops it on the next key. */
export const RichMarkdownSpaceAfterCode = Extension.create({
  name: 'richMarkdownSpaceAfterCode',
  addProseMirrorPlugins: () => [
    new Plugin({
      props: {
        decorations({ doc, selection: { $from, empty } }) {
          const space = $from.nodeBefore
          if (!empty || $from.nodeAfter || !space?.text || !/^ +$/.test(space.text)) {
            return null
          }
          const start = $from.pos - space.nodeSize
          return doc.resolve(start).nodeBefore?.marks.some(({ type }) => type.spec.code)
            ? DecorationSet.create(doc, [
                Decoration.inline(start, $from.pos, { style: 'white-space: break-spaces' })
              ])
            : null
        }
      }
    })
  ]
})
