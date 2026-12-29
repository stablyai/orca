// @vitest-environment happy-dom

import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'

import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { encodeRawMarkdownHtmlForRichEditor } from './raw-markdown-html'

function createEditor(markdown: string): Editor {
  const codec = createRichMarkdownEditorCodec()
  return new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(markdown, codec),
    contentType: 'markdown'
  })
}

const TABLE_WITH_BREAKS =
  '| Field | Description |\n' +
  '| --- | --- |\n' +
  '| verdict | Values:<br/><br/>`normal`<br>`defect` |\n'

describe('raw markdown <br> line breaks in the rich editor', () => {
  it('round-trips verbatim <br> tags after the rendered DOM is parsed again', () => {
    const editor = createEditor(TABLE_WITH_BREAKS)
    try {
      const rendered = document.createElement('div')
      rendered.innerHTML = editor.getHTML()
      expect(rendered.querySelectorAll('br[data-raw-markdown-html-inline]')).toHaveLength(3)
      expect(rendered.textContent).not.toContain('<br')

      editor.commands.setContent(rendered.innerHTML)
      const output = editor.getMarkdown()
      expect(output.match(/<br\s*\/?>/g)).toEqual(['<br/>', '<br/>', '<br>'])
      expect(output).not.toContain('`normal` `defect`')
    } finally {
      editor.destroy()
    }
  })

  it('does not accept arbitrary Markdown source from a forged break marker', () => {
    const editor = createEditor('Before<br/>after\n')
    try {
      const rendered = document.createElement('div')
      rendered.innerHTML = editor.getHTML()
      const breakNode = rendered.querySelector('br[data-raw-markdown-html-inline]')
      expect(breakNode).not.toBeNull()
      if (!breakNode) {
        throw new Error('Expected preserved break marker')
      }
      breakNode.setAttribute('data-raw-markdown-html-value', '<script>alert(1)</script>')

      editor.commands.setContent(rendered.innerHTML)
      const output = editor.getMarkdown()
      expect(output).toContain('Before<br>after')
      expect(output).not.toContain('<script>')
    } finally {
      editor.destroy()
    }
  })
})

// Marked looks ahead for a closing `_`, `*` or `~`, so one inside a placeholder ended emphasis opened before it.
describe('raw markdown HTML placeholders and emphasis', () => {
  it.each([
    [
      'Snapshots in __tests <img src="src/__tests__/a.png">\n',
      'Snapshots in \\_\\_tests <img src="src/__tests__/a.png">'
    ],
    ['Use *only <span title="x*">y</span>\n', 'Use *only <span title="x*">y</span>'],
    ['Takes ~5 min, see [[~/notes/setup]]\n', 'Takes ~5 min, see [[~/notes/setup]]'],
    ['_a <img alt="x"> b <img src="c_.png">\n', '\\_a <img alt="x"> b <img src="c_.png">'],
    [
      '[_see <img src="src/__tests__/a.png">](https://u.test)\n',
      '[\\_see <img src="src/__tests__/a.png">](https://u.test)'
    ]
  ])('keeps the tags and links in %j instead of saving a placeholder', (markdown, expected) => {
    const editor = createEditor(markdown)
    try {
      expect(editor.getMarkdown()).toBe(expected)
    } finally {
      editor.destroy()
    }
  })
})

it.each([
  '- see <a href="x"\n     title="t">docs</a>\n- b',
  '10. see <a href="x"\n    title="t">docs</a>\n11. b',
  '- [ ] see <a href="x"\n     title="t">docs</a>\n- [x] b',
  '- a\n  - see <a href="x"\n    title="t">docs</a>\n- b',
  '> - see <a href="x"\n>      title="t">docs</a>\n> - b',
  '> - use Map<K\n>   more text\n> - b',
  '> - use Map<K\n> - b\n> - see x > y'
])('keeps the indentation of a tag over two lines in a list: %j', (markdown) => {
  const editor = createEditor(markdown)
  expect(editor.getMarkdown()).toBe(markdown)
  editor.destroy()
})

it('keeps the shape of a comment whose lines are nearer the margin than the text of its item', () => {
  const editor = createEditor('- item <!--\nkey:\n  sub: 1\n--> tail')
  expect(editor.getMarkdown()).toBe('- item <!--\n  key:\n    sub: 1\n  --> tail')
  editor.destroy()
})
