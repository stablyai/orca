import type { Node as ProseMirrorNode, ResolvedPos } from '@tiptap/pm/model'
import { Plugin, PluginKey, Selection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

/** A range shows the source at its ends, `fold` hides it in the block at that position, and 'leave'
 *  keeps the transaction's caret out of any source. */
type MermaidSourceMeta = { from: number; to: number } | { fold: number } | 'leave'

/** Holds the Mermaid blocks whose folded source shows because the caret, or a revealed range, is in it. */
export const mermaidSourceKey = new PluginKey<DecorationSet>('richMarkdownMermaidSource')

export function isMermaidCodeBlock(node: ProseMirrorNode): boolean {
  return node.type.name === 'codeBlock' && node.attrs.language === 'mermaid'
}

export function isMermaidSourceShown(decorations: readonly Decoration[]): boolean {
  return decorations.some((decoration) => decoration.spec.showsMermaidSource === true)
}

function getEndsInMermaid($from: ResolvedPos, $to: ResolvedPos): ResolvedPos[] {
  const ends = $from.sameParent($to) ? [$to] : [$from, $to]
  return ends.filter(($end) => isMermaidCodeBlock($end.parent))
}

function showSourceAt($from: ResolvedPos, $to: ResolvedPos): Decoration[] {
  return getEndsInMermaid($from, $to).map(($end) =>
    Decoration.node(
      $end.before(),
      $end.after(),
      { class: 'is-source-shown' },
      { showsMermaidSource: true }
    )
  )
}

// The caret a document opens with, or a content sync leaves behind, was not put there by the person.
function movesCaret(transaction: Transaction, before: EditorState, after: EditorState): boolean {
  return (
    !transaction.getMeta('preventUpdate') &&
    (transaction.selectionSet || before.selection.$head.parent !== after.selection.$head.parent)
  )
}

/** The nearest text outside Mermaid source, below `from` first. */
function findTextOutsideMermaid(doc: ProseMirrorNode, from: number): Selection | null {
  for (const direction of [1, -1]) {
    let found = Selection.findFrom(doc.resolve(from), direction, true)
    while (found && isMermaidCodeBlock(found.$head.parent)) {
      const { $head } = found
      const next = direction > 0 ? $head.after() : $head.before()
      found = Selection.findFrom(doc.resolve(next), direction, true)
    }
    if (found) {
      return found
    }
  }
  return null
}

export function createMermaidSourcePlugin(): Plugin<DecorationSet> {
  return new Plugin<DecorationSet>({
    key: mermaidSourceKey,
    state: {
      init: () => DecorationSet.empty,
      apply(transaction, shown, before, after) {
        const { doc, selection } = after
        const meta: MermaidSourceMeta | undefined = transaction.getMeta(mermaidSourceKey)
        if (meta === 'leave') {
          return DecorationSet.empty
        }
        if (movesCaret(transaction, before, after)) {
          return DecorationSet.create(doc, showSourceAt(selection.$anchor, selection.$head))
        }
        const kept = shown.map(transaction.mapping, doc)
        if (!meta) {
          return kept
        }
        return 'fold' in meta
          ? kept.remove(kept.find(meta.fold + 1, meta.fold + 1))
          : kept.add(doc, showSourceAt(doc.resolve(meta.from), doc.resolve(meta.to)))
      }
    },
    props: {
      decorations: (state) => mermaidSourceKey.getState(state)
    },
    // A caret nobody put in the source would sit in folded text, so it moves to the text nearby.
    appendTransaction(_transactions, _before, state) {
      const { $anchor, $head } = state.selection
      const [$end] = getEndsInMermaid($anchor, $head)
      if (!$end || mermaidSourceKey.getState(state)?.find($end.pos, $end.pos).length) {
        return null
      }
      const selection = findTextOutsideMermaid(state.doc, $end.after())
      return selection && state.tr.setSelection(selection)
    }
  })
}
