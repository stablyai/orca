// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { EditorState } from '@tiptap/pm/state'
import type { DecorationSet } from '@tiptap/pm/view'
import { describe, expect, it } from 'vitest'
import { nativeChatPromptExtensions } from '../native-chat-prompt-extensions'
import { promptTextContent } from '../native-chat-prompt-document-text'
import { configureComposerMarkdown } from './native-chat-composer-markdown'

// Decorations as comparable text: kind, range, and the class or widget key they carry.
function drawn(state: EditorState): string[] {
  const sets = state.plugins
    .map((plugin) => plugin.props.decorations?.call(plugin, state))
    .filter((set): set is DecorationSet => Boolean(set && 'find' in set))
  return sets
    .flatMap((set) => set.find())
    .map((deco) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: reads ProseMirror's own decoration type to compare what is drawn; a test-only view of internals.
      const spec = deco as unknown as {
        type: { attrs?: Record<string, string>; spec?: { key?: string } }
      }
      return `${deco.from}-${deco.to} ${spec.type.attrs?.class ?? spec.type.spec?.key ?? ''}`
    })
    .sort()
}

describe('composer Markdown styling state', () => {
  it('redraws only what an edit touched, ending exactly where a full redraw would', () => {
    const editor = new Editor({ extensions: nativeChatPromptExtensions() })
    configureComposerMarkdown(editor, { enabled: true, onPickLanguage: null })
    const start =
      '# Plan\nFix **this** and _that_.\n\n- [ ] one\n- two\n\n```\ncode **not bold**\n```\n~~~\n~~~\n~~~\n\n> quote\n---\ntail `x`'
    let state = EditorState.create({
      doc: editor.schema.nodeFromJSON(promptTextContent(start)),
      plugins: editor.state.plugins
    })
    // A state's first edit draws everything; an edit that changes no text keeps the document.
    const redraw = (from: EditorState): EditorState =>
      from.apply(from.tr.insertText('x', 1).delete(1, 2))
    state = redraw(state)
    const pieces = ['**', '_', '`', '```', '~~~', '- ', '# ', 'word ', '> ', '[ ] ', '---']
    let seed = 7
    const random = (limit: number): number => {
      seed = (seed * 48271) % 2147483647
      return seed % limit
    }
    let styled = 0
    for (let step = 0; step < 300; step++) {
      // A place inside some line's text, where typing could happen.
      const line = random(state.doc.childCount)
      let at = 1
      state.doc.forEach((paragraph, offset, index) => {
        if (index === line) {
          at = offset + 1 + random(paragraph.content.size + 1)
        }
      })
      const tr =
        random(3) === 0 && at < state.doc.resolve(at).end()
          ? state.tr.delete(at, Math.min(state.doc.resolve(at).end(), at + 1 + random(3)))
          : state.tr.insertText(pieces[random(pieces.length)], at)
      if (random(3) === 0) {
        tr.split(tr.mapping.map(at))
      }
      // An IME composition defers its redraw to the next ordinary edit.
      if (random(8) === 0) {
        tr.setMeta('composition', 1)
        state = state.apply(tr)
        continue
      }
      // A draft adopted whole replaces the document with what may be the same text.
      if (random(10) === 0) {
        tr.replaceWith(0, tr.doc.content.size, tr.doc.content)
      }
      state = state.apply(tr)
      const full = redraw(EditorState.create({ doc: state.doc, plugins: state.plugins }))
      expect(drawn(state)).toEqual(drawn(full))
      styled += drawn(full).length > 0 ? 1 : 0
    }
    // The edits keep producing Markdown to draw, so the comparison is never of two empty sets.
    expect(styled).toBeGreaterThan(200)
    editor.destroy()
  })
})
