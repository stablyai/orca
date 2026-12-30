import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { fencedLines } from '../../../../../../src/shared/native-chat/input/composer/native-chat-markdown-lines'
import { spacing } from '../../../../theme/mobile-theme'
import { promptText } from './mobile-bot-prompt-document.web'

const quoteKey = new PluginKey<DecorationSet>('mobileComposerQuotes')
// ProseMirror checks each paragraph decoration against the document, as in the desktop composer.
const LINE_STYLE_BUDGET = 200_000
export const QUOTE_BORDER = '3px solid var(--mobile-quote-rule)'
const QUOTE_STYLE = {
  style: `border-inline-start:${QUOTE_BORDER};padding-inline-start:${spacing.md}px;color:var(--mobile-quote-text)`
}
// Zero size keeps the marker in the editable text and clipboard. A blank quote still needs line height.
const HIDDEN = { style: 'font-size:0;line-height:0;letter-spacing:0' }
const BLANK = { style: 'color:transparent' }

/** Length of the explicit quote prefix on each draft line, including blank lines inside a quote. */
export function mobileQuotePrefixes(text: string): ReadonlyMap<number, number> {
  const prefixes = new Map<number, number>()
  if (!/^ {0,3}>/m.test(text)) {
    return prefixes
  }
  for (const { line, index, block } of fencedLines(text)) {
    // Keep literal > characters in quoted code, even when they follow the outer marker.
    const marker = !block && /^ {0,3}>(?:[ \t]|$)/.exec(line.text)
    if (marker) {
      prefixes.set(index, marker[0].length)
    }
    if (prefixes.size * (index + 1) > LINE_STYLE_BUDGET) {
      return new Map()
    }
  }
  return prefixes
}

function quoteDecorations(doc: Node, editing: number): DecorationSet {
  const prefixes = mobileQuotePrefixes(promptText(doc))
  if (!prefixes.size) {
    return DecorationSet.empty
  }
  const decorations: Decoration[] = []
  doc.forEach((paragraph, from, index) => {
    const length = prefixes.get(index)
    if (!length || length > paragraph.content.size) {
      return
    }
    decorations.push(Decoration.node(from, from + paragraph.nodeSize, QUOTE_STYLE))
    if (index !== editing) {
      decorations.push(
        Decoration.inline(
          from + 1,
          from + 1 + length,
          length === paragraph.content.size ? BLANK : HIDDEN
        )
      )
    }
  })
  return DecorationSet.create(doc, decorations)
}

export const mobileComposerQuotes = Extension.create({
  name: 'mobileComposerQuotes',
  addProseMirrorPlugins() {
    const { editor } = this
    return [
      new Plugin<DecorationSet>({
        key: quoteKey,
        state: {
          init: (_, state) =>
            quoteDecorations(state.doc, editor.isFocused ? state.selection.$head.index(0) : -1),
          apply(tr, previous, old, state) {
            if (tr.getMeta('composition') !== undefined) {
              return previous.map(tr.mapping, tr.doc)
            }
            const line = state.selection.$head.index(0)
            if (
              !tr.docChanged &&
              !tr.getMeta('focus') &&
              !tr.getMeta('blur') &&
              !tr.getMeta(quoteKey) &&
              line === old.selection.$head.index(0)
            ) {
              return previous
            }
            return quoteDecorations(state.doc, editor.isFocused ? line : -1)
          }
        },
        props: {
          decorations: (state) => quoteKey.getState(state),
          handleDOMEvents: {
            compositionend(view) {
              // Wait for ProseMirror to finish the keyboard's marked text before restyling it.
              queueMicrotask(() => {
                if (!view.isDestroyed && !view.composing) {
                  view.dispatch(view.state.tr.setMeta(quoteKey, true))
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
