import { Extension, getChangedRanges, getMarkRange } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

function swatches(doc: Node, from: number, to: number): Decoration[] {
  const result: Decoration[] = []
  let text: string | null = ''
  let end = -1
  let start = 0
  let firstEnd = 0
  const addSwatch = (): void => {
    // Only literal colors may enter the style. CSS.supports alone also accepts variables.
    if (
      text !== null &&
      /^(?:#[\da-f]{3,8}|(?:rgb|hsl)a?\([\d.,% +\-/]+\))$/i.test(text) &&
      CSS.supports('color', text)
    ) {
      result.push(
        Decoration.inline(start, firstEnd, {
          class: 'markdown-color-swatch',
          style: `--markdown-color: ${text}`
        })
      )
    }
  }
  doc.nodesBetween(from, to, (node, pos) => {
    if (!node.isInline || !node.marks.some((mark) => mark.type.name === 'code')) {
      return
    }
    // Links can split a value. An inline atom invalidates the whole run, including its suffix.
    if (pos !== end) {
      addSwatch()
      start = pos
      firstEnd = pos + node.nodeSize
      text = ''
    }
    end = pos + node.nodeSize
    text = text !== null && node.text ? text + node.text : null
    return false
  })
  addSwatch()
  return result
}

function richMarkdownColorSwatches(): Plugin<DecorationSet> {
  const key = new PluginKey<DecorationSet>('richMarkdownColorSwatches')
  return new Plugin({
    key,
    state: {
      init: (_, { doc }) => DecorationSet.create(doc, swatches(doc, 0, doc.content.size)),
      apply(tr, previous) {
        if (!tr.docChanged) {
          return previous
        }
        const { doc } = tr
        let from = doc.content.size
        let to = 0
        for (const { newRange } of getChangedRanges(tr)) {
          // A deletion can join two code fragments or leave a new color on either side.
          from = Math.min(from, Math.max(0, newRange.from - 1))
          to = Math.max(to, Math.min(doc.content.size, newRange.to + 1))
        }
        const mapped = previous.map(tr.mapping, doc)
        if (from > to) {
          return mapped
        }
        // Include earlier linked fragments even when only the last digit changed.
        const code = doc.type.schema.marks.code
        from = getMarkRange(doc.resolve(from), code)?.from ?? from
        to = getMarkRange(doc.resolve(to), code)?.to ?? to
        // find includes decorations touching the boundary, nodesBetween excludes them.
        const stale = mapped.find(from, to).filter((d) => d.from < to && d.to > from)
        return mapped.remove(stale).add(doc, swatches(doc, from, to))
      }
    },
    props: { decorations: (state) => key.getState(state) }
  })
}

export const RichMarkdownColorSwatches = Extension.create({
  name: 'richMarkdownColorSwatches',
  addProseMirrorPlugins() {
    return [richMarkdownColorSwatches()]
  }
})
