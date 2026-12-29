// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { EditorState, TextSelection } from '@tiptap/pm/state'
import type { DecorationSet } from '@tiptap/pm/view'
import { describe, expect, it } from 'vitest'
import { nativeChatPromptExtensions } from '../native-chat-prompt-extensions'
import { promptTextContent } from '@/store/native-chat/drafts/native-chat-prompt-document-text'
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

// What a fresh state draws for the same document: its first edit draws everything.
function drawnFresh({ doc, plugins }: EditorState): string[] {
  const fresh = EditorState.create({ doc, plugins })
  return drawn(fresh.apply(fresh.tr.insertText('x', 1).delete(1, 2)))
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

  it('redraws the links that use a definition when the definition changes', () => {
    const editor = new Editor({ extensions: nativeChatPromptExtensions() })
    configureComposerMarkdown(editor, { enabled: true, onPickLanguage: null })
    const doc = editor.schema.nodeFromJSON(promptTextContent('[doc][d]\n\n[d]: https://x.dev'))
    const created = EditorState.create({ doc, plugins: editor.state.plugins })
    const state = created.apply(created.tr.insertText('x', 1).delete(1, 2))
    // `[d]:` becomes `[e]:`: the first line holds no link any more.
    const definition = state.doc.child(0).nodeSize + state.doc.child(1).nodeSize + 2
    const edited = state.apply(state.tr.insertText('e', definition, definition + 1))
    expect(edited.doc.child(2).textContent).toBe('[e]: https://x.dev')
    expect(drawn(state)).not.toEqual(drawnFresh(edited))
    expect(drawn(edited)).toEqual(drawnFresh(edited))
    editor.destroy()
  })

  it('redraws a table in a list item when the item above it goes', () => {
    const editor = new Editor({ extensions: nativeChatPromptExtensions() })
    configureComposerMarkdown(editor, { enabled: true, onPickLanguage: null })
    const doc = editor.schema.nodeFromJSON(
      promptTextContent('10. item\n\n    | a |\n    | --- |\n    | x |')
    )
    const created = EditorState.create({ doc, plugins: editor.state.plugins })
    const state = created.apply(created.tr.insertText('x', 1).delete(1, 2))
    // Without `10. `, the rows are indented code, drawn as no table.
    const edited = state.apply(state.tr.delete(1, 5))
    expect(edited.doc.child(0).textContent).toBe('item')
    expect(drawn(edited)).toEqual(drawnFresh(edited))
    editor.destroy()
  })

  it('redraws a fence in a list item when a wider marker above closes it', () => {
    const editor = new Editor({ extensions: nativeChatPromptExtensions() })
    configureComposerMarkdown(editor, { enabled: true, onPickLanguage: null })
    const doc = editor.schema.nodeFromJSON(
      promptTextContent('10. item\n\n       ```\n       x\n        ```')
    )
    const created = EditorState.create({ doc, plugins: editor.state.plugins })
    const state = created.apply(created.tr.insertText('x', 1).delete(1, 2))
    // Under `100. `, the last line is three columns past the item's text, so it closes the fence.
    const edited = state.apply(state.tr.insertText('0', 3))
    expect(edited.doc.child(0).textContent).toBe('100. item')
    expect(drawn(state)).not.toEqual(drawnFresh(edited))
    expect(drawn(edited)).toEqual(drawnFresh(edited))
    editor.destroy()
  })

  it('draws nothing over a pill whose text reads as a link', () => {
    const editor = new Editor({ extensions: nativeChatPromptExtensions() })
    configureComposerMarkdown(editor, { enabled: true, onPickLanguage: null })
    const doc = editor.schema.nodeFromJSON(promptTextContent('[Bot: Alice](bot:b1) hello **x**'))
    const created = EditorState.create({ doc, plugins: editor.state.plugins })
    // The caret at the end, away from the pill, as after typing past it.
    const tr = created.tr.insertText('x', 1).delete(1, 2)
    const state = created.apply(tr.setSelection(TextSelection.atEnd(tr.doc)))
    // The pill is the paragraph's first node, at 1-2.
    const overPill = drawn(state).filter((deco) => {
      const [from, to] = deco.split(' ')[0].split('-').map(Number)
      return from < 2 && to > 1
    })
    expect(overPill).toEqual([])
    // `**x**` past the pill is still drawn.
    expect(drawn(state).length).toBeGreaterThan(0)
    editor.destroy()
  })
})
