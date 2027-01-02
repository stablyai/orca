// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { TextSelection } from '@tiptap/pm/state'
import { describe, expect, it, vi } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'
import { createSoftBreakDomChangeParser } from './rich-markdown-soft-break'

async function withEditor(
  source: string,
  run: (editor: Editor) => void | Promise<void>
): Promise<void> {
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
    await run(editor)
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
  it('reads a typed change back with the soft breaks still soft', async () => {
    await withEditor('alpha one\nbeta two\ngamma three\n', (editor) => {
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

  it('keeps the soft breaks of a copied paragraph and collapses those of a web page', async () => {
    await withEditor('alpha one\nbeta **two\ngamma** three\n', (editor) => {
      editor.commands.selectAll()
      const { dom } = editor.view.serializeForClipboard(editor.state.selection.content())
      editor.view.pasteHTML(dom.innerHTML)
      expect(editor.getMarkdown().trimEnd()).toBe('alpha one\nbeta **two\ngamma** three')

      editor.commands.selectAll()
      editor.view.pasteHTML('<p>alpha one\n  beta two</p>')
      expect(editor.getMarkdown().trimEnd()).toBe('alpha one beta two')
    })
  })

  it('keeps the soft breaks of two list items that Delete joins', async () => {
    await withEditor('- one\n  two\n- three\n  four\n', (editor) => {
      editor.commands.setTextSelection(positionAfter(editor, 'two'))
      expect(editor.commands.joinItemForward()).toBe(true)
      expect(editor.state.doc.firstChild?.childCount).toBe(1)
      expect(editor.state.doc.textContent).toBe('one\ntwothree\nfour')
    })
  })

  it('restores the break the browser rewrote and keeps the caret after the typed letter', async () => {
    await withEditor('alpha one\nbeta two\ngamma three\n', (editor) => {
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

  it('restores a break inside marked text without touching the marks', async () => {
    await withEditor('**alpha\nbeta** tail\n', (editor) => {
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

  it.each([
    ['a hard break', 'one  \ntwo\n', { type: 'hardBreak' }],
    [
      'an HTML line break',
      'one<br>two\n',
      { type: 'rawMarkdownHtmlInline', attrs: { value: '<br>' } }
    ]
  ])('keeps the space that Chromium shows before %s', async (_name, source, lineBreak) => {
    await withEditor(source, (editor) => {
      editor.commands.setTextSelection(positionAfter(editor, 'one'))
      const text = editor.view.dom.querySelector('p')?.firstChild
      if (!text) {
        throw new Error('expected the paragraph text node')
      }
      // A plain space would not show there, and the next key would drop it.
      text.nodeValue = 'one\u00a0'
      expect(readBack(editor, { node: text, offset: 4 }).content).toEqual([
        { type: 'text', text: 'one\u00a0' },
        lineBreak,
        { type: 'text', text: 'two' }
      ])
    })
  })

  it('keeps the soft breaks when a change spanning two paragraphs is read back', async () => {
    await withEditor('alpha one\nbeta two\n\nsecond para\nmore here\n', (editor) => {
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

  it('leaves pasted HTML to the stock parser', async () => {
    await withEditor('alpha\n', (editor) => {
      const parser = editor.view.someProp('clipboardParser')
      const wrapper = document.createElement('div')
      wrapper.innerHTML = '<p>pasted\n   text</p>'
      expect(parser?.parse(wrapper).textContent).toBe('pasted text')
    })
  })

  it('keeps the lines of code copied from a web page apart, in one code block', async () => {
    // Next.js docs: Chromium copies no line break between the lines, and no <pre> from inside the block.
    const line = (code: string) =>
      `<span class="line" style="font-family: monospace; white-space: pre;"><span>${code}</span></span>`
    // Windows adds the page and the comments.
    const loose = `<html><body>\n<!--StartFragment-->${line('npm install')}${line('')}${line('  npm test')}<!--EndFragment-->\n</body></html>`
    // Docusaurus: each line is a <div>. The TypeScript handbook puts a link after the code.
    const divs = `<p>Run:</p><pre><code class="language-sh"><div class="token-line">if ok<br></div><div class="token-line"><br></div><div class="token-line">  then<br></div></code><a href="https://example.com">Try</a></pre><p>End</p>`
    const diff = `<pre><code><div class="token-line"><span class="token prefix">-</span><span class="token line">a</span><br></div><div class="token-line"><span class="token prefix">+</span><span class="token line">b</span><br></div></code></pre>`
    const cases = [
      ['', 1, loose, '```\nnpm install\n\n  npm test\n```'],
      ['', 1, divs, 'Run:\n\n```sh\nif ok\n\n  then\n```\n\n[Try](https://example.com)\n\nEnd'],
      ['', 1, diff, '```\n-a\n+b\n```'],
      ['Run ', 5, line('a') + line('b'), 'Run a  \nb'],
      ['| a |\n| --- |\n| |', 9, line('x') + line('y'), '| a      |\n| ------ |\n| x<br>y |']
    ] as const
    for (const [source, cursor, html, saved] of cases) {
      await withEditor(source, (editor) => {
        editor.commands.setTextSelection(cursor)
        editor.view.pasteHTML(html)
        expect(editor.getMarkdown().trim()).toBe(saved)
      })
    }
  })

  it('does not cancel the insert that dictation announces beside a break', async () => {
    await withEditor('alpha one\nbeta two\n', (editor) => {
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

  it('puts the break back once an IME composition beside it has ended', async () => {
    await withEditor('alpha one\nbeta two\n', async (editor) => {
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
      await Promise.resolve()
      expect(editor.state.doc.firstChild?.textContent).toBe('alpha one\n\u304bbeta two')
      expect(editor.state.selection.from).toBe(lineStart + 1)
    })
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
    async ({ needle, composed, saved }) => {
      await withEditor('alpha one\nbeta two\n', async (editor) => {
        editor.commands.setTextSelection(positionAfter(editor, needle))
        for (const { text, caret } of composed) {
          editor.view.dom.dispatchEvent(new CompositionEvent('compositionstart', { bubbles: true }))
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
        await Promise.resolve()
        expect(editor.state.doc.firstChild?.textContent).toBe(saved)
      })
    }
  )

  it('drops a held composition when the document is replaced underneath it', async () => {
    await withEditor('alpha one\nbeta two\n', async (editor) => {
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
      await Promise.resolve()
      expect(editor.state.doc.firstChild?.textContent).toBe('alpha one beta two')
    })
  })

  it('undoes and redoes a composition with its restored break in one step after a pause', async () => {
    vi.useFakeTimers()
    try {
      await withEditor('alpha one\nbeta two\n', async (editor) => {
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
        await Promise.resolve()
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
