import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import * as S from '../../../../components/composer-input/composer-input-styles'
import { radii, spacing, type } from '../../../../theme/mobile-theme'
import { draftMarkdown, MARKDOWN_PILL } from './mobile-composer-markdown-lines'

const markdownKey = new PluginKey<DecorationSet>('mobileComposerMarkdown')

// Zero size keeps the markers in the editable text and clipboard. Blank quotes need line height.
export const composerMarkdownCss = `
.mc-md-quote {
  border-inline-start: 3px solid var(--mobile-quote-rule);
  padding-inline-start: ${spacing.md}px;
  color: var(--mobile-quote-text);
}
.mc-md-h1 {font-size:${type.chatHeading1.fontSize}px;line-height:${type.chatHeading1.lineHeight}px}
.mc-md-h2 {font-size:${type.detailTitle.fontSize}px;line-height:${type.detailTitle.lineHeight}px}
.mc-md-h3 {font-size:${type.chatHeading3.fontSize}px;line-height:${type.chatHeading3.lineHeight}px}
.mc-md-h1, .mc-md-h2, .mc-md-h3, .mc-md-strong {font-weight:${type.chatHeading1.fontWeight}}
.mc-md-em {font-style:italic}
.mc-md-s {text-decoration:line-through}
.mc-md-link {text-decoration:underline}
.mc-md-line:not(.mc-md-editing) .mc-md-url {padding-inline-start:${spacing.xs}px}
.mc-md-url, .mc-md-fence, .mc-md-number, .mc-md-marker {color:var(--mobile-quote-text)}
.mc-md-block, .mc-md-code {font-family:${type.code.fontFamily};font-size:${type.code.fontSize}px}
.mc-md-block {background:var(--mobile-code-block);padding-inline:${spacing.sm}px}
.mc-md-code {background:var(--mobile-code-fill);border-radius:${radii.mark}px;padding-inline:${spacing.xxs}px}
.mc-md-code[data-continues-before] {padding-inline-start:0;border-start-start-radius:0;border-end-start-radius:0}
.mc-md-code[data-continues-after] {padding-inline-end:0;border-start-end-radius:0;border-end-end-radius:0}
.mc-md-line:not(.mc-md-editing) .mc-md-blank {color:transparent}
.mc-md-line:not(.mc-md-editing) :is(.mc-md-marker,.mc-md-bullet,.mc-md-task,.mc-md-checked) {
  font-size:0;line-height:0;letter-spacing:0;
}
.mc-md-line:not(.mc-md-editing) .mc-md-bullet::before {content:'•'}
.mc-md-line:not(.mc-md-editing) .mc-md-task::before {content:'☐'}
.mc-md-line:not(.mc-md-editing) .mc-md-checked::before {content:'☑'}
.mc-md-line :is(.mc-md-bullet,.mc-md-task,.mc-md-checked)::before {
  font-size:${S.COMPOSER_TEXT_SIZE}px;line-height:inherit;color:var(--mobile-quote-text);
}
`

export const mobileComposerMarkdown = Extension.create({
  name: 'mobileComposerMarkdown',
  addProseMirrorPlugins() {
    const { editor } = this
    let previousDoc: Node | undefined
    let parsed = draftMarkdown('')
    function decorationsFor(doc: Node, editing: number): DecorationSet {
      if (previousDoc !== doc) {
        // Atom nodes occupy one document position, regardless of their serialized prompt length.
        parsed = draftMarkdown(
          doc.textBetween(0, doc.content.size, '\n', MARKDOWN_PILL),
          parsed.cache
        )
        previousDoc = doc
      }
      if (!parsed.lines.size) {
        return DecorationSet.empty
      }
      const decorations: Decoration[] = []
      doc.forEach((paragraph, from, index) => {
        const line = parsed.lines.get(index)
        if (!line) {
          return
        }
        const editingClass = index === editing ? ' mc-md-editing' : ''
        decorations.push(
          Decoration.node(from, from + paragraph.nodeSize, {
            class: 'mc-md-line ' + line.className + editingClass
          })
        )
        for (const run of line.runs) {
          decorations.push(
            Decoration.inline(from + 1 + run.from, from + 1 + run.to, { class: run.className })
          )
        }
      })
      return DecorationSet.create(doc, decorations)
    }
    return [
      new Plugin<DecorationSet>({
        key: markdownKey,
        state: {
          init: (_, state) =>
            decorationsFor(state.doc, editor.isFocused ? state.selection.$head.index(0) : -1),
          apply(tr, previous, old, state) {
            if (tr.getMeta('composition') !== undefined) {
              return previous.map(tr.mapping, tr.doc)
            }
            const line = state.selection.$head.index(0)
            if (
              !tr.docChanged &&
              !tr.getMeta('focus') &&
              !tr.getMeta('blur') &&
              !tr.getMeta(markdownKey) &&
              line === old.selection.$head.index(0)
            ) {
              return previous
            }
            return decorationsFor(state.doc, editor.isFocused ? line : -1)
          }
        },
        props: {
          decorations: (state) => markdownKey.getState(state),
          handleDOMEvents: {
            compositionend(view) {
              // ProseMirror queues its final DOM flush in a microtask after this handler.
              setTimeout(() => {
                if (!view.isDestroyed && !view.composing) {
                  view.dispatch(view.state.tr.setMeta(markdownKey, true))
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
