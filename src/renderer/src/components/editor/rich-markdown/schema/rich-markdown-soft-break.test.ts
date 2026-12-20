// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { describe, expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from './rich-markdown-extensions'
import {
  RICH_MARKDOWN_SOFT_BREAK_CLASS,
  createSoftBreakDomChangeParser,
  richMarkdownSoftBreakPluginKey
} from './rich-markdown-soft-break'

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

/** The document text each collapsed range covers, in document order. */
function softBreaks(editor: Editor): string[] {
  const set = richMarkdownSoftBreakPluginKey.getState(editor.state)
  return (set?.find() ?? [])
    .toSorted((left, right) => left.from - right.from)
    .map((decoration) => editor.state.doc.textBetween(decoration.from, decoration.to))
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

describe('rich markdown soft breaks', () => {
  it('collapses only the line break of hard-wrapped prose', () => {
    withEditor('first line\nsecond line\nthird line\n', (editor) => {
      expect(softBreaks(editor)).toEqual(['\n', '\n'])
      const collapsed = editor.view.dom.querySelectorAll(`p .${RICH_MARKDOWN_SOFT_BREAK_CLASS}`)
      expect([...collapsed].map((span) => span.textContent)).toEqual(['\n', '\n'])
      expect(editor.view.dom.textContent).toBe('first line\nsecond line\nthird line')
    })
  })

  it('leaves a paragraph without a line break alone', () => {
    withEditor('one line with  two spaces\n\n# Heading\n', (editor) => {
      expect(softBreaks(editor)).toEqual([])
    })
  })

  it('covers the break in list items, quotes and marked text', () => {
    withEditor(
      '- item text\n  continued here\n\n> quoted **bold\n> still bold** text\n',
      (editor) => {
        expect(softBreaks(editor)).toEqual(['\n', '\n'])
      }
    )
  })

  it('follows a break that is typed, moved and removed', () => {
    withEditor('alpha\nbeta\n\ngamma\n', (editor) => {
      editor.commands.insertContentAt(positionAfter(editor, 'gam'), 'X \n\t Y')
      expect(softBreaks(editor)).toEqual(['\n', ' \n\t '])

      editor.commands.insertContentAt(1, 'typed ')
      expect(softBreaks(editor)).toEqual(['\n', ' \n\t '])

      const breakEnd = positionAfter(editor, 'alpha\n')
      editor.commands.deleteRange({ from: breakEnd - 1, to: breakEnd })
      expect(softBreaks(editor)).toEqual([' \n\t '])
      expect(editor.getMarkdown()).toBe('typed alphabeta\n\ngamX \n\t Yma')
    })
  })

  it('stops collapsing a break once the paragraph becomes a code block', () => {
    withEditor('alpha\nbeta\n\ngamma\ndelta\n', (editor) => {
      editor.commands.setTextSelection(2)
      editor.commands.setNode('codeBlock')
      expect(editor.state.doc.firstChild?.textContent).toBe('alpha\nbeta')
      expect(softBreaks(editor)).toEqual(['\n'])
      expect(positionAfter(editor, 'gamma\n')).toBeGreaterThan(positionAfter(editor, 'alpha\n'))
    })
  })

  it('rescans when the whole document is replaced', () => {
    withEditor('alpha\nbeta\n', (editor) => {
      editor.commands.setContent('one\n\ntwo\nthree\nfour\n', { contentType: 'markdown' })
      expect(softBreaks(editor)).toEqual(['\n', '\n'])
    })
  })

  it('reads a typed change back with the soft breaks still soft', () => {
    withEditor('alpha one\nbeta two\ngamma three\n', (editor) => {
      const paragraph = editor.view.dom.querySelector('p')
      if (!paragraph) {
        throw new Error('expected a rendered paragraph')
      }
      // What Chromium leaves behind after a word is typed into the second source line.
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

  it('types beside a soft break without rewriting the break', () => {
    withEditor('alpha one\nbeta two\n', (editor) => {
      const typeAt = (position: number, data: string): boolean => {
        editor.commands.setTextSelection(position)
        const event = new InputEvent('beforeinput', {
          bubbles: true,
          cancelable: true,
          data,
          inputType: 'insertText'
        })
        editor.view.dom.dispatchEvent(event)
        return event.defaultPrevented
      }

      expect(typeAt(positionAfter(editor, 'alpha one'), '!')).toBe(true)
      expect(typeAt(positionAfter(editor, 'alpha one!\n'), 'Z')).toBe(true)
      expect(editor.getMarkdown()).toBe('alpha one!\nZbeta two')
      expect(softBreaks(editor)).toEqual(['\n'])

      // Away from the break the browser keeps typing natively.
      expect(typeAt(positionAfter(editor, 'beta'), 'x')).toBe(false)
      expect(editor.getMarkdown()).toBe('alpha one!\nZbeta two')
    })
  })
})
