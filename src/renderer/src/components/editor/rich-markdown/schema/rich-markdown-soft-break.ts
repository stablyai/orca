import { Extension } from '@tiptap/core'
import {
  DOMParser as ProseMirrorDOMParser,
  type Node as ProseMirrorNode,
  type ParseOptions,
  type Schema
} from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { createPastedHtmlParser } from '../clipboard/rich-markdown-pasted-html-parser'
import {
  applyRestores,
  findRewrittenSoftBreaks,
  mapThroughRestores,
  readInlineText,
  readRangeNeighbors,
  type TextRange
} from './rich-markdown-soft-break-restore'

type RenderedNodeRule = { node?: string; preserveWhitespace?: boolean | 'full' }
/** prosemirror-view also passes the rule of each node it already rendered, which the public type leaves out. */
type DomChangeParseOptions = ParseOptions & {
  ruleFromNode?: (node: Node) => RenderedNodeRule | null
}

/** The paragraph text and selection an IME composition started from. */
type HeldComposition = {
  pos: number
  tail: number
  before: string
  selection: TextRange
  /** The id prosemirror-view tags this composition's transactions with. */
  historyId?: unknown
}

export class SoftBreakDomChangeParser extends ProseMirrorDOMParser {
  private composition: HeldComposition | null = null

  constructor(
    schema: Schema,
    rules: ProseMirrorDOMParser['rules'],
    private readonly getView: () => EditorView | null
  ) {
    super(schema, rules)
  }

  /** Hands over the composition that no later DOM change picked up. */
  takeComposition(): HeldComposition | null {
    const held = this.composition
    this.composition = null
    return held
  }

  /** Follows a document change: forgets the held composition when it reaches outside the composed text. */
  trackChange(transaction: Transaction): void {
    const held = this.composition
    if (!held) {
      return
    }
    // Why: a reload or a programmatic edit can replace the paragraph while the IME is still composing, and the
    // held offsets would then point into text the composition never touched.
    const stale = transaction.mapping.maps.some((map, index) => {
      const doc = transaction.docs[index]
      if (held.pos > doc.content.size) {
        return true
      }
      const end = doc.resolve(held.pos).end()
      let outside = false
      map.forEach((from, to) => {
        outside ||= from < held.pos || to > end
      })
      return outside
    })
    if (stale) {
      this.composition = null
      return
    }
    held.historyId = transaction.getMeta('composition') ?? held.historyId
  }

  parse(dom: Node, options: DomChangeParseOptions = {}): ProseMirrorNode {
    const { ruleFromNode } = options
    const softBreakOptions: DomChangeParseOptions = { ...options }
    const inParagraph = options.topNode?.type.name === 'paragraph'
    if (inParagraph) {
      softBreakOptions.preserveWhitespace = 'full'
    }
    if (ruleFromNode) {
      // Why: a change that spans paragraphs is read from the document, and the view then supplies each rendered
      // paragraph's rule itself, ahead of the schema rules below.
      softBreakOptions.ruleFromNode = (node) => {
        const rule = ruleFromNode(node)
        return rule?.node === 'paragraph' ? { ...rule, preserveWhitespace: 'full' } : rule
      }
    }
    const parsed = super.parse(dom, softBreakOptions)
    return inParagraph ? this.restoreSoftBreaks(dom, options, parsed) : parsed
  }

  private restoreSoftBreaks(
    dom: Node,
    options: DomChangeParseOptions,
    parsed: ProseMirrorNode
  ): ProseMirrorNode {
    const view = this.getView()
    const start = options.context
    if (!view || !start || start.parent !== options.topNode) {
      return parsed
    }
    const paragraph = start.parent
    let rangeEnd = paragraph.content.size
    if (options.to !== undefined && options.to < dom.childNodes.length) {
      try {
        rangeEnd = view.posAtDOM(dom, options.to, 1) - start.start()
      } catch {
        return parsed
      }
    }
    if (rangeEnd < start.parentOffset || rangeEnd > paragraph.content.size) {
      return parsed
    }
    let before = readInlineText(paragraph.content.cut(start.parentOffset, rangeEnd))
    const after = readInlineText(parsed.content)
    if (before === null || after === null) {
      return parsed
    }
    const reach = before.length
    const clamp = (position: number): number => Math.max(0, Math.min(reach, position - start.pos))
    let selection = { from: clamp(view.state.selection.from), to: clamp(view.state.selection.to) }
    const tail = paragraph.content.size - rangeEnd
    const held = this.composition
    if (view.composing) {
      // Why: an IME drops its composition when the text node it writes into is redrawn, so the document follows
      // the DOM until the composition ends and the breaks are put back from where it started.
      if (!held) {
        this.composition = { pos: start.pos, tail, before, selection }
      }
      return parsed
    }
    this.composition = null
    if (held && held.pos === start.pos && held.tail === tail) {
      before = held.before
      selection = held.selection
    }
    const found: { entry: { pos?: number }; pos: number }[] = []
    for (const entry of options.findPositions ?? []) {
      if (entry.pos !== undefined) {
        found.push({ entry, pos: entry.pos })
      }
    }
    const carets = found.map((position) => position.pos)
    const restores = findRewrittenSoftBreaks(
      before,
      after,
      selection,
      carets.length === 0
        ? { from: after.length, to: 0 }
        : { from: Math.min(...carets), to: Math.max(...carets) },
      readRangeNeighbors(paragraph, start.parentOffset, rangeEnd)
    )
    if (restores.length === 0) {
      return parsed
    }
    for (const { entry, pos } of found) {
      entry.pos = mapThroughRestores(pos, restores)
    }
    return parsed.copy(applyRestores(parsed.content, restores, this.schema))
  }
}

/** Puts back the breaks an IME composition rewrote, once the composition is over. */
function restoreAfterComposition(view: EditorView, parser: SoftBreakDomChangeParser): void {
  // Why: an IME can start the next composition before this callback runs; the restore then waits for its end.
  if (view.composing) {
    return
  }
  const held = parser.takeComposition()
  if (!held || view.isDestroyed || held.pos > view.state.doc.content.size) {
    return
  }
  const start = view.state.doc.resolve(held.pos)
  const paragraph = start.parent
  const rangeEnd = paragraph.content.size - held.tail
  if (paragraph.type.name !== 'paragraph' || rangeEnd < start.parentOffset) {
    return
  }
  const after = readInlineText(paragraph.content.cut(start.parentOffset, rangeEnd))
  if (after === null) {
    return
  }
  const reach = after.length
  const clamp = (position: number): number => Math.max(0, Math.min(reach, position - held.pos))
  const { selection } = view.state
  const restores = findRewrittenSoftBreaks(
    held.before,
    after,
    held.selection,
    { from: clamp(selection.from), to: clamp(selection.to) },
    readRangeNeighbors(paragraph, start.parentOffset, rangeEnd)
  )
  if (restores.length === 0) {
    return
  }
  const transaction = view.state.tr
  for (const restore of restores.toReversed()) {
    transaction.insertText(restore.text, held.pos + restore.from, held.pos + restore.to)
  }
  if (held.historyId !== undefined) {
    // Why: after a pause the history plugin would otherwise make the restored breaks an undo step of their own.
    transaction.setMeta('composition', held.historyId)
  }
  view.dispatch(transaction)
}

/** Reads typed DOM changes back without losing a paragraph's soft line breaks and plain spaces. */
export function createSoftBreakDomChangeParser(
  schema: Schema,
  getView: () => EditorView | null = () => null
): SoftBreakDomChangeParser {
  // Why: ProseMirror reparses the edited paragraph on every keystroke and maps "\n" to a hardBreak node.
  const rules = ProseMirrorDOMParser.fromSchema(schema).rules.map((rule) =>
    'node' in rule && rule.node === 'paragraph'
      ? { ...rule, preserveWhitespace: 'full' as const }
      : rule
  )
  return new SoftBreakDomChangeParser(schema, rules, getView)
}

// Why: paragraphs keep source line breaks as "\n" text shown as a space. On every edit ProseMirror reads the
// paragraph back from the DOM, where the stock parser turns "\n" into a hard break and Chromium has already
// replaced the whitespace beside the caret with a plain space. Both are undone while the change is read, so the
// editor needs no decoration per paragraph and no input event is cancelled.
export const RichMarkdownSoftBreak = Extension.create({
  name: 'richMarkdownSoftBreak',
  addProseMirrorPlugins() {
    const { schema } = this.editor
    let editorView: EditorView | null = null
    const domParser = createSoftBreakDomChangeParser(schema, () => editorView)
    return [
      new Plugin({
        key: new PluginKey('richMarkdownSoftBreak'),
        state: {
          init: () => null,
          apply(transaction) {
            if (transaction.docChanged) {
              domParser.trackChange(transaction)
            }
            return null
          }
        },
        props: {
          domParser,
          // Paste falls back to domParser, and a web page must keep collapsing its formatting whitespace.
          clipboardParser: createPastedHtmlParser(schema, domParser)
        },
        view(view) {
          editorView = view
          // Why: browsers write the committed text before this event, so no DOM change may follow to carry the
          // breaks back. ProseMirror's own listener comes first and flushes pending changes in a microtask.
          const onCompositionEnd = (): void =>
            queueMicrotask(() => restoreAfterComposition(view, domParser))
          view.dom.addEventListener('compositionend', onCompositionEnd)
          return {
            destroy() {
              view.dom.removeEventListener('compositionend', onCompositionEnd)
              editorView = null
            }
          }
        }
      })
    ]
  }
})
