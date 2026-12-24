// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { describe, expect, it, vi } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'
import { createSoftBreakDomChangeParser } from './rich-markdown-soft-break'

function withEditor<T>(source: string, run: (editor: Editor) => T): T {
  const codec = createRichMarkdownEditorCodec()
  const element = document.createElement('div')
  document.body.append(element)
  const editor = new Editor({
    element,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  try {
    return run(editor)
  } finally {
    editor.destroy()
    element.remove()
  }
}

function positionAfter(editor: Editor, needle: string): number {
  let found = -1
  editor.state.doc.descendants((node, pos) => {
    const index = node.text?.indexOf(needle) ?? -1
    if (found === -1 && index !== -1) {
      found = pos + index + needle.length
    }
  })
  return found
}

/** Reads the first paragraph back the way prosemirror-view does after the browser changed its DOM. */
function readBack(
  editor: Editor,
  caret: { node: Node; offset: number }
): { content: unknown; caret: number | undefined } {
  const paragraph = editor.view.dom.querySelector('p')
  const parser = editor.view.someProp('domParser')
  if (!paragraph || !parser) {
    throw new Error('expected a rendered paragraph and a DOM-change parser')
  }
  const start = editor.state.doc.resolve(1)
  const findPositions: { node: Node; offset: number; pos?: number }[] = [caret]
  // The options prosemirror-view passes for a change inside one paragraph.
  const viewOptions = {
    topNode: start.parent,
    topMatch: start.parent.contentMatchAt(0),
    topOpen: true,
    from: 0,
    to: paragraph.childNodes.length,
    preserveWhitespace: true,
    findPositions,
    context: start
  }
  const parsed = parser.parse(paragraph, viewOptions)
  return { content: parsed.toJSON().content, caret: findPositions[0].pos }
}

describe('rich markdown soft breaks', () => {
  it('reads a typed change back with the soft breaks still soft', () => {
    withEditor('alpha one\nbeta two\ngamma three\n', (editor) => {
      const paragraph = editor.view.dom.querySelector('p')
      if (!paragraph) {
        throw new Error('expected a rendered paragraph')
      }
      paragraph.innerHTML = 'alpha one\nbeta really two\ngamma  three<br>'
      const parser = createSoftBreakDomChangeParser(editor.schema)
      const topNode = editor.state.doc.firstChild ?? undefined
      const parsed = parser.parse(paragraph, { topNode, preserveWhitespace: true })
      expect(parsed.toJSON().content).toEqual([
        { type: 'text', text: 'alpha one\nbeta really two\ngamma  three' },
        { type: 'hardBreak' }
      ])

      const wrapper = document.createElement('div')
      wrapper.innerHTML = '<ul><li><p>item text\ncontinued here</p></li></ul>'
      const nested = parser.parse(wrapper, { preserveWhitespace: true })
      expect(nested.textContent).toBe('item text\ncontinued here')
    })
  })

  it('restores the break the browser rewrote and keeps the caret after the typed letter', () => {
    withEditor('alpha one\nbeta two\ngamma three\n', (editor) => {
      editor.commands.setTextSelection(positionAfter(editor, 'alpha one\n'))
      const text = editor.view.dom.querySelector('p')?.firstChild
      if (!text) {
        throw new Error('expected the paragraph text node')
      }
      text.nodeValue = 'alpha one rbeta two\ngamma three'
      expect(readBack(editor, { node: text, offset: 11 })).toEqual({
        content: [{ type: 'text', text: 'alpha one\nrbeta two\ngamma three' }],
        caret: 11
      })
    })
  })

  it('restores a break inside marked text without touching the marks', () => {
    withEditor('**alpha\nbeta** tail\n', (editor) => {
      editor.commands.setTextSelection(positionAfter(editor, 'alpha'))
      const text = editor.view.dom.querySelector('p strong')?.firstChild
      if (!text) {
        throw new Error('expected the bold text node')
      }
      text.nodeValue = 'alphax beta'
      expect(readBack(editor, { node: text, offset: 6 })).toEqual({
        content: [
          { type: 'text', text: 'alphax\nbeta', marks: [{ type: 'bold' }] },
          { type: 'text', text: ' tail' }
        ],
        caret: 6
      })
    })
  })

  it('keeps the soft breaks when a change spanning two paragraphs is read back', () => {
    withEditor('alpha one\nbeta two\n\nsecond para\nmore here\n', (editor) => {
      const { doc } = editor.state
      // The options prosemirror-view passes when the changed range starts outside a paragraph.
      const viewOptions = {
        topNode: doc,
        topMatch: doc.contentMatchAt(0),
        topOpen: true,
        from: 0,
        to: editor.view.dom.childNodes.length,
        preserveWhitespace: true,
        ruleFromNode: (node: Node & { pmViewDesc?: { parseRule(): object } }) =>
          node.pmViewDesc?.parseRule() ?? null
      }
      const parsed = createSoftBreakDomChangeParser(editor.schema).parse(
        editor.view.dom,
        viewOptions
      )
      expect(parsed.toJSON().content).toEqual([
        { type: 'paragraph', content: [{ type: 'text', text: 'alpha one\nbeta two' }] },
        { type: 'paragraph', content: [{ type: 'text', text: 'second para\nmore here' }] }
      ])
    })
  })

  it('leaves pasted HTML to the stock parser', () => {
    withEditor('alpha\n', (editor) => {
      const parser = editor.view.someProp('clipboardParser')
      const wrapper = document.createElement('div')
      wrapper.innerHTML = '<p>pasted\n   text</p>'
      expect(parser?.parse(wrapper).textContent).toBe('pasted text')
    })
  })

  it('does not cancel the insert that dictation announces beside a break', () => {
    withEditor('alpha one\nbeta two\n', (editor) => {
      editor.commands.setTextSelection(positionAfter(editor, 'alpha one\n'))
      const event = new InputEvent('beforeinput', {
        bubbles: true,
        cancelable: true,
        data: 'dictated',
        inputType: 'insertText'
      })
      expect(editor.view.dom.dispatchEvent(event)).toBe(true)
    })
  })

  it('puts the break back once an IME composition beside it has ended', () => {
    vi.useFakeTimers()
    try {
      withEditor('alpha one\nbeta two\n', (editor) => {
        const lineStart = positionAfter(editor, 'alpha one\n')
        editor.commands.setTextSelection(lineStart)
        const text = editor.view.dom.querySelector('p')?.firstChild
        if (!text) {
          throw new Error('expected the paragraph text node')
        }
        editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        expect(editor.view.composing).toBe(true)
        text.nodeValue = 'alpha one \u304bbeta two'
        // While the IME composes, the document follows the DOM so the composition is not redrawn.
        expect(readBack(editor, { node: text, offset: 11 }).content).toEqual([
          { type: 'text', text: 'alpha one \u304bbeta two' }
        ])
        editor.view.dispatch(editor.state.tr.insertText(' \u304b', lineStart - 1, lineStart))

        editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
        vi.advanceTimersByTime(1)
        expect(editor.state.doc.firstChild?.textContent).toBe('alpha one\n\u304bbeta two')
        expect(editor.state.selection.from).toBe(lineStart + 1)
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it.each([
    {
      side: 'line start',
      needle: 'alpha one\n',
      composed: [
        { text: 'alpha one \u304bbeta two', caret: 11 },
        { text: 'alpha one \u304b\u306abeta two', caret: 12 }
      ],
      saved: 'alpha one\n\u304b\u306abeta two'
    },
    {
      side: 'line end',
      needle: 'alpha one',
      composed: [
        { text: 'alpha one\u304b beta two', caret: 10 },
        { text: 'alpha one\u304b\u306a beta two', caret: 11 }
      ],
      saved: 'alpha one\u304b\u306a\nbeta two'
    }
  ])(
    'keeps the break when one composition follows another without a gap at a $side',
    ({ needle, composed, saved }) => {
      vi.useFakeTimers()
      try {
        withEditor('alpha one\nbeta two\n', (editor) => {
          editor.commands.setTextSelection(positionAfter(editor, needle))
          for (const { text, caret } of composed) {
            editor.view.dom.dispatchEvent(
              new CompositionEvent('compositionstart', { bubbles: true })
            )
            const node = editor.view.dom.querySelector('p')?.firstChild
            if (!node) {
              throw new Error('expected the paragraph text node')
            }
            node.nodeValue = text
            readBack(editor, { node, offset: caret })
            const { tr } = editor.state
            tr.insertText(text, 1, tr.doc.resolve(1).end())
            editor.view.dispatch(tr.setSelection(TextSelection.create(tr.doc, 1 + caret)))
            editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
          }
          vi.advanceTimersByTime(1)
          expect(editor.state.doc.firstChild?.textContent).toBe(saved)
        })
      } finally {
        vi.useRealTimers()
      }
    }
  )

  it('drops a held composition when the document is replaced underneath it', () => {
    vi.useFakeTimers()
    try {
      withEditor('alpha one\nbeta two\n', (editor) => {
        editor.commands.setTextSelection(positionAfter(editor, 'alpha one\n'))
        const text = editor.view.dom.querySelector('p')?.firstChild
        if (!text) {
          throw new Error('expected the paragraph text node')
        }
        editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        text.nodeValue = 'alpha one \u304bbeta two'
        readBack(editor, { node: text, offset: 11 })

        // A reload while the IME is still composing: the same words, now on one line.
        editor.commands.setContent('alpha one beta two', { contentType: 'markdown' })
        editor.commands.setTextSelection(positionAfter(editor, 'beta'))
        editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
        vi.advanceTimersByTime(1)
        expect(editor.state.doc.firstChild?.textContent).toBe('alpha one beta two')
      })
    } finally {
      vi.useRealTimers()
    }
  })

  it('undoes and redoes a composition with its restored break in one step after a pause', () => {
    vi.useFakeTimers()
    try {
      withEditor('alpha one\nbeta two\n', (editor) => {
        const lineStart = positionAfter(editor, 'alpha one\n')
        editor.commands.setTextSelection(lineStart)
        const text = editor.view.dom.querySelector('p')?.firstChild
        if (!text) {
          throw new Error('expected the paragraph text node')
        }
        editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
        text.nodeValue = 'alpha one \u304bbeta two'
        readBack(editor, { node: text, offset: 11 })
        // prosemirror-view tags every transaction of a composition with its id.
        const composed = editor.state.tr.insertText(' \u304b', lineStart - 1, lineStart)
        editor.view.dispatch(composed.setMeta('composition', 7))

        // Longer than the history plugin's grouping delay, as when choosing a candidate.
        vi.advanceTimersByTime(2000)
        editor.view.dom.dispatchEvent(new CompositionEvent('compositionend', { bubbles: true }))
        vi.advanceTimersByTime(1)
        expect(editor.state.doc.firstChild?.textContent).toBe('alpha one\n\u304bbeta two')
        editor.commands.undo()
        expect(editor.state.doc.firstChild?.textContent).toBe('alpha one\nbeta two')
        editor.commands.redo()
        expect(editor.state.doc.firstChild?.textContent).toBe('alpha one\n\u304bbeta two')
      })
    } finally {
      vi.useRealTimers()
    }
  })
})
