// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest'
import { createRichMarkdownEditorDocument } from '../create-rich-markdown-editor-document'
import { RICH_MARKDOWN_EDITOR_MARKUP } from '../document/document-markup'
import { quietRichMarkdownEditorHost } from '../document/rich-markdown-editor-host.test-support'
import type { RichMarkdownEditorDocument } from '../document/document-host-seams'
import type { MobileRichMarkdownEditorMessage } from '../mobile-rich-markdown-editor-contract'

let mounted: RichMarkdownEditorDocument | undefined

afterEach(() => {
  mounted?.stop()
  mounted = undefined
  document.body.innerHTML = ''
})

function open(markdown: string) {
  document.body.innerHTML = RICH_MARKDOWN_EDITOR_MARKUP
  const messages: MobileRichMarkdownEditorMessage[] = []
  const editorDocument = createRichMarkdownEditorDocument(
    quietRichMarkdownEditorHost({ postToHost: (message) => messages.push(message) })
  )
  mounted = editorDocument
  editorDocument.send.setMarkdown(markdown, 7)
  return { editorDocument, messages, editor: document.getElementById('editor')! }
}

const contexts = [
  { name: 'bullet', source: '- Intro\n- Next\n\nOutside', selector: 'li' },
  { name: 'ordered', source: '10. Intro\n11. Next\n\nOutside', selector: 'li' },
  { name: 'task', source: '- [x] Intro\n- [ ] Next\n\nOutside', selector: 'li > div' },
  {
    name: 'nested ordered',
    source: '- Parent\n  3. Intro\n  4. Next\n- Last\n\nOutside',
    selector: 'ol li'
  }
]

describe('mobile list code blocks', () => {
  it.each(contexts)(
    'preserves literal code and continuation paragraphs in $name items',
    ({ source, selector }) => {
      const { editorDocument, editor } = open(source)
      const body = editor.querySelector(selector)!
      body.innerHTML =
        '<p>Before <strong>bold</strong><br>continued</p><pre data-language="js"><code></code></pre><p>After <em>tail</em></p>'
      const code = '  indented\n\ttab\n\t\n    \n\n````\n<tag>&amp; &#60;'
      body.querySelector('code')!.textContent = code
      const before = body.innerHTML
      editor.dispatchEvent(new Event('input'))
      const saved = editorDocument.send.currentMarkdown()
      expect(body.innerHTML).toBe(before)
      editorDocument.send.setMarkdown(saved, 8)
      const reopened = editor.querySelector(selector)!
      expect(reopened.querySelector('pre')?.textContent).toBe(code)
      expect(reopened.querySelector('pre')?.getAttribute('data-language')).toBe('js')
      expect(Array.from(reopened.querySelectorAll('p')).map((node) => node.textContent)).toEqual([
        'Before boldcontinued',
        'After tail'
      ])
      expect(reopened.querySelector('p br')).not.toBeNull()
      expect(reopened.querySelector('strong')?.textContent).toBe('bold')
      expect(reopened.querySelector('em')?.textContent).toBe('tail')
      expect(editor.querySelector(':scope > p')?.textContent).toBe('Outside')
    }
  )

  it('keeps tables, quotes, rules and headings after a list fence as their own blocks', () => {
    const source = [
      '1. Run:',
      '   ```bash',
      '   x',
      '   ```',
      '   | Flag | Desc |',
      '   | --- | --- |',
      '   | a | b |',
      '2. Note',
      '   ```',
      '   y',
      '   ```',
      '   > careful',
      '3. Rule',
      '   ```',
      '   z',
      '   ```',
      '   ***',
      '- # Title',
      '  ```',
      '  w',
      '  ```',
      '  ### Sub'
    ].join('\n')
    const { editorDocument, editor } = open(source)
    expect(editor.querySelectorAll('li pre').length).toBe(4)
    expect(editor.querySelector('table td')?.textContent).toBe('a')
    expect(editor.querySelector('hr')).not.toBeNull()
    expect(editor.querySelector('ul li p')?.textContent).toBe('# Title')

    const saved = editorDocument.send.currentMarkdown()
    expect(saved).toContain('| Flag | Desc |')
    expect(saved).toContain('careful')
    expect(saved).toContain('### Sub')
    expect(saved).toContain('- # Title')
    editorDocument.send.setMarkdown(saved, 8)
  })
})
