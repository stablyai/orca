// @vitest-environment happy-dom
import { Editor } from '@tiptap/core'
import { expect, it } from 'vitest'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'

function openAndSave(titleHtml: string): { title: string | undefined; saved: string | undefined } {
  const codec = createRichMarkdownEditorCodec()
  const source = `<details>\n<summary>${titleHtml}</summary>\n\nbody\n\n</details>`
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(source, codec),
    contentType: 'markdown'
  })
  const title = editor.state.doc.firstChild?.firstChild?.textContent
  const saved = /<summary>(.*)<\/summary>/.exec(editor.getMarkdown())?.[1]
  editor.destroy()
  return { title, saved }
}

// [title in the file, text in the editor, title after a save or '' when unchanged]
const TITLES: [string, string, string][] = [
  ['error_log.txt [truncated] ~/x 2 * 3', 'error_log.txt [truncated] ~/x 2 * 3', ''],
  ['C:\\Users\\me\\.config', 'C:\\Users\\me\\.config', ''],
  ['tests/__init__.py', 'tests/__init__.py', ''],
  ['https://example.com/a_b', 'https://example.com/a_b', ''],
  ['use &lt;img src=x onerror=y&gt; &amp;lt;', 'use <img src=x onerror=y> &lt;', ''],
  ['&#42;word&#42; &#91;x&#93;(y)', '*word* [x](y)', ''],
  ['**bold_x** `c_d`', 'bold_x c_d', ''],
  ['&amp;ref95; &commat;x', '&ref95; @x', '&amp;ref95; @x'],
  ['saved\\_before \\[x\\]', 'saved_before [x]', 'saved_before [x]']
]

it('saves a toggle title as the text GitHub shows and reopens it unchanged', () => {
  for (const [source, text, rewritten] of TITLES) {
    const saved = rewritten || source
    expect(openAndSave(source), source).toEqual({ title: text, saved })
    expect(openAndSave(saved), saved).toEqual({ title: text, saved })
  }
})
