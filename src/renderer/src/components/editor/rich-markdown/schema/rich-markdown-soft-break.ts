import { Extension } from '@tiptap/core'
import {
  DOMParser as ProseMirrorDOMParser,
  type Node as ProseMirrorNode,
  type ParseOptions,
  type Schema
} from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

export const RICH_MARKDOWN_SOFT_BREAK_CLASS = 'rich-markdown-soft-break'

export const richMarkdownSoftBreakPluginKey = new PluginKey<DecorationSet>('richMarkdownSoftBreak')

function isBlank(text: string, index: number): boolean {
  const code = text.charCodeAt(index)
  return code === 0x20 || code === 0x09
}

function collectParagraphSoftBreaks(
  paragraph: ProseMirrorNode,
  paragraphPos: number,
  decorations: Decoration[]
): void {
  paragraph.forEach((child, offset) => {
    const text = child.text
    if (!text) {
      return
    }
    const base = paragraphPos + 1 + offset
    let index = text.indexOf('\n')
    while (index !== -1) {
      // Continuation-line indentation belongs to the break so reflowed prose keeps one gap.
      let from = index
      while (from > 0 && isBlank(text, from - 1)) {
        from -= 1
      }
      let to = index + 1
      while (to < text.length && (text[to] === '\n' || isBlank(text, to))) {
        to += 1
      }
      decorations.push(
        Decoration.inline(base + from, base + to, { class: RICH_MARKDOWN_SOFT_BREAK_CLASS })
      )
      index = text.indexOf('\n', to)
    }
  })
}

function createSoftBreakDecorations(doc: ProseMirrorNode): DecorationSet {
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (node.type.name === 'paragraph') {
      collectParagraphSoftBreaks(node, pos, decorations)
    }
    return !node.isTextblock
  })
  return decorations.length === 0 ? DecorationSet.empty : DecorationSet.create(doc, decorations)
}

function refreshChangedTextblocks(tr: Transaction, mapped: DecorationSet): DecorationSet {
  const doc = tr.doc
  const seen = new Set<number>()
  const stale: Decoration[] = []
  const fresh: Decoration[] = []
  tr.mapping.maps.forEach((stepMap, stepIndex) => {
    const rest = tr.mapping.slice(stepIndex + 1)
    stepMap.forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      const from = Math.max(0, rest.map(newStart, -1) - 1)
      const to = Math.min(doc.content.size, rest.map(newEnd, 1) + 1)
      doc.nodesBetween(from, to, (node, pos) => {
        if (!node.isTextblock) {
          return true
        }
        if (!seen.has(pos)) {
          seen.add(pos)
          stale.push(...mapped.find(pos, pos + node.nodeSize))
          if (node.type.name === 'paragraph') {
            collectParagraphSoftBreaks(node, pos, fresh)
          }
        }
        return false
      })
    })
  })
  const kept = stale.length === 0 ? mapped : mapped.remove(stale)
  return fresh.length === 0 ? kept : kept.add(doc, fresh)
}

type RenderedNodeRule = { node?: string; preserveWhitespace?: boolean | 'full' }
/** prosemirror-view also passes the rule of each node it already rendered, which the public type leaves out. */
type DomChangeParseOptions = ParseOptions & {
  ruleFromNode?: (node: Node) => RenderedNodeRule | null
}

class SoftBreakDomChangeParser extends ProseMirrorDOMParser {
  parse(dom: Node, options: DomChangeParseOptions = {}): ProseMirrorNode {
    const { ruleFromNode } = options
    const softBreakOptions: DomChangeParseOptions = { ...options }
    if (options.topNode?.type.name === 'paragraph') {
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
    return super.parse(dom, softBreakOptions)
  }
}

/** Reads typed DOM changes back without turning a paragraph's soft line breaks into hard breaks. */
export function createSoftBreakDomChangeParser(schema: Schema): ProseMirrorDOMParser {
  // Why: ProseMirror reparses the edited paragraph on every keystroke and maps "\n" to a hardBreak node.
  const rules = ProseMirrorDOMParser.fromSchema(schema).rules.map((rule) =>
    'node' in rule && rule.node === 'paragraph'
      ? { ...rule, preserveWhitespace: 'full' as const }
      : rule
  )
  return new SoftBreakDomChangeParser(schema, rules)
}

function insertTextBesideSoftBreak(view: EditorView, event: InputEvent): boolean {
  const text = event.data
  const { selection } = view.state
  if (event.inputType !== 'insertText' || !text || view.composing || !selection.empty) {
    return false
  }
  const { from } = selection
  const softBreaks = richMarkdownSoftBreakPluginKey.getState(view.state)
  if (!softBreaks || softBreaks.find(from, from).length === 0) {
    return false
  }
  // Why: Chromium rewrites the collapsed "\n" as a space or U+00A0 when it inserts text into that run itself.
  event.preventDefault()
  const insert = (): Transaction => view.state.tr.insertText(text, from).scrollIntoView()
  if (!view.someProp('handleTextInput', (handle) => handle(view, from, from, text, insert))) {
    view.dispatch(insert())
  }
  return true
}

// Why: a paragraph styled `white-space: normal` makes Chromium store typed spaces as U+00A0 and drop the space after
// inline code, so only the soft line breaks themselves are collapsed and the rest of the paragraph keeps real spaces.
export const RichMarkdownSoftBreak = Extension.create({
  name: 'richMarkdownSoftBreak',
  addProseMirrorPlugins() {
    const { schema } = this.editor
    return [
      new Plugin<DecorationSet>({
        key: richMarkdownSoftBreakPluginKey,
        state: {
          init: (_config, state) => createSoftBreakDecorations(state.doc),
          apply: (tr, decorations) =>
            tr.docChanged
              ? refreshChangedTextblocks(tr, decorations.map(tr.mapping, tr.doc))
              : decorations
        },
        props: {
          decorations(state) {
            return richMarkdownSoftBreakPluginKey.getState(state) ?? DecorationSet.empty
          },
          domParser: createSoftBreakDomChangeParser(schema),
          // Paste falls back to domParser, and pasted HTML must keep collapsing its formatting whitespace.
          clipboardParser: ProseMirrorDOMParser.fromSchema(schema),
          handleDOMEvents: {
            beforeinput: (view, event) => insertTextBesideSoftBreak(view, event)
          }
        }
      })
    ]
  }
})
