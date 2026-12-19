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

  it('emits link label and URL decorations with incremental redraw parity', () => {
    const editor = new Editor({ extensions: nativeChatPromptExtensions() })
    configureComposerMarkdown(editor, { enabled: true, onPickLanguage: null })
    const start =
      'for this [task](https://app.example.com/1/123) here\n\nsecond [doc](https://example.com/path_(1)) tail'
    let state = EditorState.create({
      doc: editor.schema.nodeFromJSON(promptTextContent(start)),
      plugins: editor.state.plugins
    })
    const redraw = (from: EditorState): EditorState =>
      from.apply(from.tr.insertText('x', 1).delete(1, 2))
    state = redraw(state)

    expect(state.doc.textBetween(0, state.doc.content.size, '\n')).toBe(start)
    // First paragraph starts at pos 1; '[task]' is offsets 9..15 -> pos 10..16, URL is 15..46 -> pos 16..47.
    expect(drawn(state)).toContain('10-16 nc-md-link')
    expect(drawn(state)).toContain('16-47 nc-md-link-url')
    // Second paragraph starts after 51 chars + 2 paragraph boundaries + empty paragraph (size 2) = pos 55.
    const secondParaStart = 1 + 'for this [task](https://app.example.com/1/123) here'.length + 2 + 2
    const docLabelFrom = secondParaStart + 'second '.length
    const docLabelTo = docLabelFrom + '[doc]'.length
    const docUrlTo = docLabelTo + '(https://example.com/path_(1))'.length
    expect(drawn(state)).toContain(`${docLabelFrom}-${docLabelTo} nc-md-link`)
    expect(drawn(state)).toContain(`${docLabelTo}-${docUrlTo} nc-md-link-url`)

    // Incremental edits around inline links must match a full redraw every step.
    const edits: ((current: EditorState) => EditorState)[] = [
      (current) => current.apply(current.tr.insertText(' updated', 15)),
      (current) => current.apply(current.tr.insertText('?a=1', 54)),
      (current) => current.apply(current.tr.delete(23, 24)),
      (current) => current.apply(current.tr.insertText(']', 23)),
      (current) => current.apply(current.tr.insertText('lead ', 1)),
      (current) => current.apply(current.tr.split(20))
    ]
    for (const edit of edits) {
      state = edit(state)
      const full = redraw(EditorState.create({ doc: state.doc, plugins: state.plugins }))
      expect(drawn(state)).toEqual(drawn(full))
    }
    editor.destroy()
  })
})
