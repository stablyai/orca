import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { RTL_LETTER_PATTERN } from '../../../../../../shared/text/first-strong-text-direction'
import { latinQuotedRuns } from '../../../../../../shared/text/ltr-quoted-runs'

const MAX_DOC_SIZE = 20_000

/** An English quote inside a Persian paragraph reads left to right as a unit, trailing punctuation included. */
export const NativeChatPromptLtrQuotes = Extension.create({
  name: 'nativeChatPromptLtrQuotes',
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: new PluginKey('nativeChatPromptLtrQuotes'),
        props: {
          decorations: ({ doc }) => {
            if (doc.content.size > MAX_DOC_SIZE) {
              return null
            }
            const decorations: Decoration[] = []
            doc.descendants((node, pos) => {
              if (node.type.name === 'paragraph') {
                if (RTL_LETTER_PATTERN.test(node.textContent)) {
                  node.forEach((child, offset) => {
                    if (!child.isText || !child.text) {
                      return
                    }
                    for (const [start, end] of latinQuotedRuns(child.text)) {
                      const from = pos + 1 + offset
                      decorations.push(
                        Decoration.inline(from + start, from + end, { class: 'bidi-ltr-run' })
                      )
                    }
                  })
                }
                return false
              }
              return true
            })
            return decorations.length > 0 ? DecorationSet.create(doc, decorations) : null
          }
        }
      })
    ]
  }
})
