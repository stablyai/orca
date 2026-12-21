import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import type { Node } from '@tiptap/pm/model'
import { proseDirection } from '../text/prose-direction'

export function createProseDirectionPlugin({
  blockTypes,
  attribute,
  readText
}: {
  blockTypes: ReadonlySet<string>
  attribute: string
  readText: (node: Node) => string
}): Plugin<DecorationSet> {
  const directions = new WeakMap<Node, 'auto' | 'rtl'>()
  function decorate(doc: Node): DecorationSet {
    const decorations: Decoration[] = []
    const rtlEnds: number[] = []
    doc.descendants((node, pos) => {
      if (!blockTypes.has(node.type.name)) {
        return
      }
      let dir = directions.get(node)
      if (!dir) {
        dir = proseDirection(readText(node))
        directions.set(node, dir)
      }
      while (rtlEnds.length > 0 && rtlEnds.at(-1)! <= pos) {
        rtlEnds.pop()
      }
      if (dir === 'rtl') {
        decorations.push(Decoration.node(pos, pos + node.nodeSize, { dir, [attribute]: dir }))
        rtlEnds.push(pos + node.nodeSize)
      } else if (rtlEnds.length > 0) {
        // Why: a block inside an RTL container must not inherit its direction.
        decorations.push(Decoration.node(pos, pos + node.nodeSize, { dir: 'auto' }))
      }
    })
    return DecorationSet.create(doc, decorations)
  }
  return new Plugin<DecorationSet>({
    state: {
      init: (_, state) => decorate(state.doc),
      apply: (transaction, previous) =>
        transaction.docChanged ? decorate(transaction.doc) : previous
    },
    props: {
      decorations(state) {
        return this.getState(state)
      }
    }
  })
}
