// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { encodeRawMarkdownHtmlForRichEditor } from '../../rich-markdown/raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../../rich-markdown/schema/rich-markdown-extensions'
import { createRichMarkdownEditorCodec } from '../../rich-markdown/document/rich-markdown-source-transport'
import { getMarkdownRichModeUnsupportedReason } from './markdown-rich-mode'
import { createRichMarkdownHtmlSuperscriptLinkContext } from '../../rich-markdown/citations/rich-markdown-html-superscript-link-context'

function createTestEditor(markdown: string): Editor {
  const codec = createRichMarkdownEditorCodec()
  return new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({
      codec,
      htmlSuperscriptLinks: true,
      htmlSuperscriptLinkContext: createRichMarkdownHtmlSuperscriptLinkContext({
        sourceFilePath: '',
        worktreeId: '',
        worktreeRoot: null,
        sourceOwner: { kind: 'unknown' }
      })
    }),
    content: encodeRawMarkdownHtmlForRichEditor(markdown, codec, { htmlSuperscriptLinks: true }),
    contentType: 'markdown'
  })
}

function roundTripMarkdown(content: string): string {
  const editor = createTestEditor(content)

  try {
    // Serialization can match byte-for-byte while schema-invalid content crashes on the next edit; check the document too.
    editor.state.doc.check()
    return editor.getMarkdown().trimEnd()
  } finally {
    editor.destroy()
  }
}

function markdownAfterTextReplace(content: string, search: string, replacement: string): string {
  const editor = createTestEditor(content)

  try {
    let from = -1
    editor.state.doc.descendants((node, pos) => {
      if (from !== -1 || !node.isText || !node.text) {
        return
      }
      const index = node.text.indexOf(search)
      if (index !== -1) {
        from = pos + index
      }
    })
    if (from === -1) {
      throw new Error(`Missing text: ${search}`)
    }
    editor.view.dispatch(editor.state.tr.insertText(replacement, from, from + search.length))
    return editor.getMarkdown().trimEnd()
  } finally {
    editor.destroy()
  }
}

describe('rich markdown round trip', () => {
  it('keeps a paragraph that starts with a link whose text has a bracketed label', () => {
    const markdown = 'Before\n\n[\\[RFC\\]: Auth](https://x.dev/12)\n\nAfter'
    expect(roundTripMarkdown(markdown)).toBe(markdown)
    expect(
      roundTripMarkdown('Before\n\n[\\[RFC\\] Auth [v2]: login](https://x.dev/12)\n\nAfter')
    ).toBe('Before\n\n[\\[RFC\\] Auth \\[v2\\]: login](https://x.dev/12)\n\nAfter')
  })

  it.each([
    ['- ', '\n'],
    ['1. ', '\n'],
    ['1. [ ] ', '\n   \n']
  ])('keeps a table in a %j item that has no text', (marker, gap) => {
    const indent = ' '.repeat(marker.indexOf(' ') + 1)
    const table = '| A   | B   |\n| --- | --- |\n| 1   | 2   |'.replace(/^/gm, indent)
    const markdown = `${marker}${gap}${table}`
    expect(roundTripMarkdown(markdown)).toBe(markdown)
  })

  it('keeps a file out of rich mode when a backtick in a definition label pairs past its colon', () => {
    // The encoder drops this line, so a rich edit would delete it.
    const markdown = 'Before\n\n[`a]: b`\n\nAfter'
    expect(getMarkdownRichModeUnsupportedReason(markdown)).toBe('reference-links')
  })

  it('keeps paragraph text shaped like a link definition when another line is edited', () => {
    // Linear descriptions have no rich-mode gate, so a dropped line is saved as deleted.
    const markdown = 'Before\n[foo\\] `sample]: code`\nAfter'
    expect(markdownAfterTextReplace(markdown, 'Before', 'Edited')).toContain('`sample]: code`')
  })

  it.each([
    '## Before',
    'Before\n===',
    'Before\n\n---',
    'Before\n\n```\ncode\n```',
    '> # Before',
    '- [ ] Before\n  more',
    'Before\n\n<!-- note -->',
    'Before\n\n[unused]: https://x.dev\n    code',
    'Before\n\n[^1]: A longer note.\n\n    more text',
    'Before\n\n> [q]: https://x.dev'
  ])('keeps the line after an unused link definition below %j', (block) => {
    // marked reads a kept definition's next line as its title and drops both.
    const markdown = `${block}\n[docs]: https://x.dev\n(kept words)\n\nAfter`
    expect(markdownAfterTextReplace(markdown, 'Before', 'Edited')).toContain('(kept words)')
  })

  it('keeps a checklist example inside inline code as text', () => {
    // Why: the task-list tokenizer found `- [ ]` after the backtick and turned the code into a checkbox.
    const markdown = '`- [ ] Run tests` means pending.\n\n- [ ] Write docs'
    expect(roundTripMarkdown(markdown)).toBe(markdown)
  })

  it.each([
    '- plain\n\n- [ ] read [the\n  docs](https://x.dev) first\n- [ ] next',
    '- outer\n  - plain\n  - [ ] milk and\n    eggs'
  ])('keeps a wrapped task below a plain bullet in one paragraph in %j', (markdown) => {
    // Why: the wrapped line became a second paragraph, and the blank line saved with it broke the link.
    expect(roundTripMarkdown(markdown)).toBe(markdown)
  })

  it('saves only the written text of a checkbox on the line below its bullet', () => {
    expect(roundTripMarkdown('- plain\n-\n  [ ] foo\n  bar')).toBe(
      '- plain\n\n- [ ] \n\n  [ ] foo\n  bar'
    )
  })

  it.each([
    ['./Setup Guide.md', './Setup%20Guide.md'],
    ['./Setup Guide).md', './Setup%20Guide\\).md'],
    ['./Setup (draft).md', './Setup%20(draft).md'],
    ['./Setup\\\\(draft).md', './Setup\\\\(draft).md'],
    // Why: a Windows folder link's final backslash escaped the closing paren, so the saved link read back as text.
    ['.\\docs\\\\', '.\\docs\\\\']
  ])('saves a link to %s as a destination that reads back', (href, saved) => {
    expect(roundTripMarkdown(`See [the guide](<${href}>).`)).toBe(`See [the guide](${saved}).`)
    expect(roundTripMarkdown(`See [the guide](${saved}).`)).toBe(`See [the guide](${saved}).`)
    expect(roundTripMarkdown(`[ref]: <${href}>\n\nSee [the guide][ref].`)).toBe(
      `See [the guide](${saved}).`
    )
  })

  it.each([
    ['one two three', 'one two', 'two three', '**one *two*** *three*'],
    // Inside a word or beside punctuation the markers would pair up differently.
    ['onetwothree', 'onetwo', 'twothree', '**one*two***<em>three</em>'],
    ['one two, three', 'one two', 'two, three', '**one *two***<em>, three</em>']
  ])('saves bold and italic that partly overlap in %j', (content, bold, italic, saved) => {
    const editor = createTestEditor(content)
    try {
      const end = 1 + content.length
      editor.commands.setTextSelection({ from: 1, to: 1 + bold.length })
      editor.commands.toggleBold()
      editor.commands.setTextSelection({ from: end - italic.length, to: end })
      editor.commands.toggleItalic()
      expect(editor.getMarkdown().trimEnd()).toBe(saved)
    } finally {
      editor.destroy()
    }
    expect(roundTripMarkdown(saved)).toBe(saved)
  })

  it('keeps typed backticks inside code next to a linked code span', () => {
    const saved = markdownAfterTextReplace(
      'Use [`key`](https://example.org)`value`.',
      'value',
      '`value`'
    )
    expect(saved).toBe('Use [`key`](https://example.org)`` `value` ``.')
    expect(roundTripMarkdown(saved)).toBe(saved)
  })

  it('keeps an indented first block in a collapsible section', () => {
    const section = (body: string) => `<details>\n<summary>Steps</summary>\n\n${body}\n\n</details>`
    expect(roundTripMarkdown(section('    npm install\n    npm test'))).toBe(
      section('```\nnpm install\nnpm test\n```')
    )
    expect(roundTripMarkdown(section('  - one\n  - two'))).toBe(section('- one\n- two'))
  })

  it('keeps a literal title and its escaped example through body and title edits', () => {
    const section = (title: string, body: string) =>
      `<details>\n<summary>${title}</summary>\n\n${body}\n\n</details>`
    const initial = section('__init__.py [truncated] &lt;div&gt;', 'Body')
    expect(markdownAfterTextReplace(initial, 'Body', 'Edited')).toBe(
      section('__init__.py [truncated] &lt;div&gt;', 'Edited')
    )
    expect(markdownAfterTextReplace(section('a\nb', 'Body'), 'a', 'a\\')).toBe(
      section('a&bsol;\nb', 'Body')
    )
    const edited = markdownAfterTextReplace(
      section('Log', 'Body'),
      'Log',
      'error_log.txt [x] <div>'
    )
    expect(edited).toBe(section('error_log.txt &lsqb;x&rsqb; &lt;div&gt;', 'Body'))
    expect(markdownAfterTextReplace(edited, '<div>', '<span>')).toBe(
      section('error_log.txt &lsqb;x&rsqb; &lt;span&gt;', 'Body')
    )
  })

  it.each([
    ['- ', '  '],
    ['1. ', '   '],
    ['- [ ] ', '  '],
    ['1. [ ] ', '   ']
  ])('keeps a toggle inside a %j list item when reopened', (marker, indent) => {
    const toggle =
      '<details class="orca-details" data-orca-toggle="heading-1" open>\n<summary>My toggle</summary>\n\nBody\n\n</details>'
    const markdown = `${marker}item\n${toggle.replace(/^/gm, indent)}`
    const emptyItem = `${marker}\n${toggle.replace(/^/gm, indent)}`
    for (const source of [markdown, emptyItem]) {
      const editor = createTestEditor(source)
      try {
        expect(editor.state.doc.firstChild?.firstChild?.child(1).type.name).toBe('details')
      } finally {
        editor.destroy()
      }
      expect(roundTripMarkdown(source)).toBe(source)
    }
    expect(roundTripMarkdown(markdown.replaceAll('\n', '\r\n'))).toBe(markdown)
    expect(getMarkdownRichModeUnsupportedReason(markdown)).toBeNull()
  })

  it('keeps nested toggles, doc links, code summaries, and separators in list toggles', () => {
    const markdown = [
      '- outer',
      '  - child',
      '  ',
      '  <details class="orca-details" open>',
      '  <summary>Use `Array&lt;T&gt;`</summary>',
      '  ',
      '  See [[Guide|**Docs**]]',
      '  ',
      '  ```html',
      '  </details>',
      '  ```',
      '  ',
      '  - inner',
      '    <details class="orca-details" open>',
      '    <summary>Nested</summary>',
      '    ',
      '    Inside',
      '    ',
      '    </details>',
      '  ',
      '  </details>',
      '- quoted',
      '  > quote',
      '  ',
      '  <details open>',
      '  <summary>After quote</summary>',
      '  ',
      '  Body',
      '  ',
      '  </details>'
    ].join('\n')
    const editor = createTestEditor(markdown)
    try {
      const types: string[] = []
      const summaryTexts: string[] = []
      editor.state.doc.descendants((node) => {
        types.push(node.type.name)
        if (node.type.name === 'detailsSummary') {
          summaryTexts.push(node.textContent)
        }
      })
      expect(types.filter((name) => name === 'details')).toHaveLength(3)
      expect(types).toContain('markdownDocLink')
      expect(summaryTexts).toEqual(['Use Array<T>', 'Nested', 'After quote'])
    } finally {
      editor.destroy()
    }
    expect(roundTripMarkdown(markdown)).toBe(markdown)
  })

  it('leaves raw-HTML, non-canonical, mis-indented, and unclosed list toggles untouched', () => {
    const base = '- item\n  <details>\n  <summary>Title</summary>\n\n  Body\n\n  </details>'
    const cases = [
      base.replace('<details>', '<details id="custom">'),
      base.replace('<details>', '  <details>'),
      base.replace('</details>', '</details >'),
      base.replaceAll('summary', 'SUMMARY'),
      base.replace('Body', '<p>Body</p>'),
      base.replace('Body', 'Body <!-- note -->'),
      base.replace('Title', 'Title<sup><a href="https://example.com">1</a></sup>'),
      '- item\n  <details>\n  <summary>Unclosed</summary>\n\n  Body',
      '- item\n  <details>\n  <summary>Outer</summary>\n\n  <details>\n  <summary>Inner</summary>\n\n  Body\n\n  </details>',
      '- item\n  <details id="custom">\n  <summary>Outer</summary>\n\n  <details>\n  <summary>Inner</summary>\n\n  Body\n\n  </details>\n\n  </details>'
    ]
    for (const markdown of cases) {
      expect(getMarkdownRichModeUnsupportedReason(markdown)).toBeNull()
      const editor = createTestEditor(markdown)
      try {
        let hasDetails = false
        editor.state.doc.descendants((node) => {
          if (node.type.name === 'details') {
            hasDetails = true
          }
        })
        expect(hasDetails).toBe(false)
      } finally {
        editor.destroy()
      }
    }
  })

  it('preserves an image in a details summary across an edit', () => {
    expect(
      markdownAfterTextReplace(
        '<details><summary>Toggle ![i](x.png)</summary><p>Body</p></details>\n',
        'Toggle',
        'Switch'
      )
    ).toBe('<details>\n<summary>Switch ![i](x.png)</summary>\n\nBody\n\n</details>')
  })

  it('keeps tags inside code when a collapsible section is edited', () => {
    const section = (body: string) =>
      `<details>\n<summary>Toggle</summary>\n\n${body}\n\n\`a<br>b\`\n\n\`\`\`html\n<p>one<br>two</p>\n\`\`\`\n\n</details>`
    expect(markdownAfterTextReplace(section('Body'), 'Body', 'Text')).toBe(section('Text'))
  })

  it('keeps an inline closing tag inside the code span when editing a collapsible section', () => {
    const source = '<details>\n<summary>Demo</summary>\n\nUse `</details>` here.\n\n</details>'
    expect(markdownAfterTextReplace(source, 'here', 'there')).toBe(
      '<details>\n<summary>Demo</summary>\n\nUse `</details>` there.\n\n</details>'
    )
  })

  it('keeps every closing tag when a nested title has a lone backtick', () => {
    const source =
      '<details><summary>Outer</summary>\n\n<details><summary>Use `</summary><p>Body</p></details> and ` outside\n\n</details>'
    expect(roundTripMarkdown(source)).toBe(source)
  })

  it('keeps tags in quoted and list code inside a collapsible section', () => {
    for (const code of [
      '> ~~~html\n> <p>one<br>two</p>\n> ~~~',
      '> ```html\n> <p>one<br>two</p>\n> ```',
      '- Item\n\n    ~~~html\n    <p>one<br>two</p>\n    ~~~'
    ]) {
      const source = `<details>\n<summary>\`Array<T>\`</summary>\n\n${code}\n\n</details>`
      expect(roundTripMarkdown(source)).toContain('<p>one<br>two</p>')
    }
    const list = '- ```js\n  a()\n  ```'
    const source = `<details>\n<summary>Toggle</summary>\n\n${list}\n\n<div align="center">Centered</div>\n\n\`\`\`js\nrun()\n\`\`\`\n\n</details>\n\nBody`
    expect(markdownAfterTextReplace(source, 'Body', 'Text')).toContain('<div align="center">')
  })

  it('keeps paragraph and break tags in indented code inside a collapsible section', () => {
    for (const code of [
      '    <p>hello</p>',
      '    const a = 1\n    <p>hello</p>',
      '    const a = 1\n    line1<br>line2',
      '\t<p>tabbed</p>'
    ]) {
      const source = `<details>\n<summary>Title</summary>\n\n${code}\n\n</details>`
      expect(roundTripMarkdown(source)).toBe(source)
      expect(getMarkdownRichModeUnsupportedReason(source)).toBeNull()
    }
  })

  it('keeps inline formatting and HTML after a fenced block in a tight list', () => {
    const source = '- Run\n  ```js\n  call()\n  ```\n  Check **bold** and List<T>.'
    expect(roundTripMarkdown(source)).toBe(
      '- Run\n  ```js\n  call()\n  ```\n\n  Check **bold** and List<T>.'
    )
  })

  it.each([
    [
      '- Open\n\n    <img src="a.png" width="9">\n\n    Then **pick**.\n\n- Save',
      '- Open\n    <img src="a.png" width="9">\n\n    Then **pick**.\n- Save'
    ],
    ['- [ ] Open\n\t<br>\n- [ ] Save', '- [ ] Open\n    <br>\n- [ ] Save'],
    [
      '10. Open\n    <!-- a -->\n    Then.\n11. Save',
      '10. Open\n    <!-- a -->\n\n    Then.\n11. Save'
    ],
    ['1. one\n\n2. two\n<br>\n    text', '1. one\n2. two\n   <br>\n\n    text'],
    ['- a\n  - b\n\n  <br>\n- c', '- a\n  - b\n  \n  <br>\n- c'],
    ['- a\n\nb\n\n    <br>', '- a\n\nb\n\n    <br>']
  ])('keeps an HTML line inside its list step in %j', (source, expected) => {
    expect(roundTripMarkdown(source)).toBe(expected)
  })

  it.each([
    ['- \n- b', '- \n- b'],
    ['* \n* b\n', '- \n- b'],
    ['> - \n> - b\n', '> - \n> - b'],
    ['- \n  - nested\n- b', '- \n  - nested\n- b'],
    ['- \n  > q', '- \n  > q'],
    ['- \n  text', '- text']
  ])('keeps the list whose first line is blank in %j across two saves', (source, expected) => {
    const once = roundTripMarkdown(source)
    expect(once).toBe(expected)
    expect(roundTripMarkdown(once)).toBe(expected)
  })

  it('keeps the parent bullet a paragraph when Enter then Tab leaves an empty nested bullet', () => {
    const editor = createTestEditor('- one\n- two\n')
    try {
      editor.commands.setTextSelection('- one'.length + 1)
      expect(editor.state.selection.$from.parentOffset).toBe('one'.length)
      expect(editor.commands.splitListItem('listItem')).toBe(true)
      expect(editor.commands.sinkListItem('listItem')).toBe(true)
      const reopened = createTestEditor(editor.getMarkdown())
      try {
        expect(reopened.getJSON()).toEqual(editor.getJSON())
      } finally {
        reopened.destroy()
      }
    } finally {
      editor.destroy()
    }
  })

  it.each(['- a\n\n  ---\n- b', '- a\n\n  b\n\n  - \n- c'])(
    'does not turn list item text above a dash line into a heading in %j',
    (source) => {
      const editor = createTestEditor(source)
      const reopened = createTestEditor(editor.getMarkdown())
      try {
        expect(JSON.stringify(editor.getJSON())).not.toContain('heading')
        expect(reopened.getJSON()).toEqual(editor.getJSON())
      } finally {
        reopened.destroy()
        editor.destroy()
      }
    }
  )

  it('passes later fenced code through verbatim after a fence that directly follows a paragraph', () => {
    const markdown = 'Intro\n```text\na\n```\n\nBetween\n\n```java\nList<T> items;\n```\n'
    expect(encodeRawMarkdownHtmlForRichEditor(markdown, createRichMarkdownEditorCodec())).toBe(
      markdown
    )
  })

  it('ends inline code spans at the paragraph and keeps unmatched backticks literal', () => {
    const listMarkdown =
      '* item\n  ```ts\n  x\n  ```\n* stray `a\n* `List<T>`\n\n\nPress ``` then `List<T>`\n'
    expect(encodeRawMarkdownHtmlForRichEditor(listMarkdown, createRichMarkdownEditorCodec())).toBe(
      listMarkdown
    )

    const htmlMarkdown =
      'Intro:\n```\ncode\n```\nPress the ` key, then run `make`.\n\n<div>x</div>\n\nSee `foo`.\n'
    const codec = createRichMarkdownEditorCodec()
    const encoded = encodeRawMarkdownHtmlForRichEditor(htmlMarkdown, codec)
    expect(encoded).toContain(codec.transport.create('inline-html', '<div>'))
    expect(encoded.endsWith('\n\nSee `foo`.\n')).toBe(true)
    expect(getMarkdownRichModeUnsupportedReason(htmlMarkdown)).toBeNull()
  })

  it.each([
    [
      'a CRLF multi-line JSX fence',
      '<div>x</div>\r\n\r\n```tsx\r\n<Button\r\n  onClick={go}\r\n/>\r\n```\r\n\r\nAfter.\r\n'
    ],
    ['a shell fence', '<div>x</div>\n\n```sh\npsql db <dump.sql\n```\n\n* step -> done\n']
  ])('does not compare HTML-looking text in %s against the round trip', (_name, markdown) => {
    expect(getMarkdownRichModeUnsupportedReason(markdown)).toBeNull()
  })

  it('opens a fence on the same line as a list marker', () => {
    const codec = createRichMarkdownEditorCodec()
    const encoded = encodeRawMarkdownHtmlForRichEditor(
      '- ```ts\n  List<T> a;\n  ```\n\nText <b>x</b>\n\n```\nMap<K>\n```\n',
      codec
    )
    expect(encoded).toBe(
      `- \`\`\`ts\n  List<T> a;\n  \`\`\`\n\nText ${codec.transport.create('inline-html', '<b>')}x${codec.transport.create('inline-html', '</b>')}\n\n\`\`\`\nMap<K>\n\`\`\`\n`
    )
    const fencedListFence = '```\n- ```\nList<T>\n```\n'
    expect(encodeRawMarkdownHtmlForRichEditor(fencedListFence, codec)).toBe(fencedListFence)
  })
})

describe('rich markdown code fence length', () => {
  function reopenedBlocks(markdown: string): { type: string; text: string }[] {
    const editor = createTestEditor(markdown)
    try {
      return editor.state.doc.children.map((node) => ({
        type: node.type.name,
        text: node.textContent
      }))
    } finally {
      editor.destroy()
    }
  }

  it.each([
    [
      'a ```js sample inside a ````md block',
      '````md\n```js\nx\n```\n````\n\nAfter\n',
      '```js\nx\n```'
    ],
    ['a ``` line inside a ~~~ block', '~~~md\n```\nx\n```\n~~~\n\nAfter\n', '```\nx\n```'],
    [
      'a ```` line inside a ````` block',
      '`````md\n````\nx\n````\n`````\n\nAfter\n',
      '````\nx\n````'
    ],
    [
      'a ``` line indented three spaces',
      '````md\n   ```\nx\n   ```\n````\n\nAfter\n',
      '   ```\nx\n   ```'
    ],
    ['a ~~~ line inside a ~~~~ block', '~~~~txt\n~~~\nx\n~~~\n~~~~\n\nAfter\n', '~~~\nx\n~~~'],
    [
      'a ```~~~ line, which marked reads as a closing fence',
      '````md\n```~~~\nx\n````\n\nAfter\n',
      '```~~~\nx'
    ]
  ])('keeps %s as one block', (_name, source, code) => {
    const once = roundTripMarkdown(source)

    expect(roundTripMarkdown(once)).toBe(once)
    expect(reopenedBlocks(once)).toEqual([
      { type: 'codeBlock', text: expect.stringContaining(code) },
      { type: 'paragraph', text: 'After' }
    ])
  })

  it('writes a longer fence than the longest fence-like line in the code', () => {
    expect(roundTripMarkdown('````md\n```js\nx\n```\n````\n')).toBe('````md\n```js\nx\n```\n````')
    expect(roundTripMarkdown('`````md\n````\nx\n````\n`````\n')).toBe(
      '`````md\n````\nx\n````\n`````'
    )
  })
})

describe('rich markdown ordered list start numbers', () => {
  it.each([
    [' 9. Run tests\n10. Publish\n11. Verify', '9. Run tests\n10. Publish\n11. Verify'],
    [
      '1. Release\n\n    9. Run tests\n   10. Publish\n   11. Verify\n2. Done',
      '1. Release\n   \n   9. Run tests\n   10. Publish\n   11. Verify\n2. Done'
    ],
    ['  1. a\n1. b\n2. c', '1. a\n2. b\n3. c'],
    [' 1. a\n2. b\n 3. c', '1. a\n2. b\n3. c']
  ])('keeps every ordered item in %j through a round trip', (markdown, expected) => {
    const saved = roundTripMarkdown(markdown)
    expect(saved).toBe(expected)
    expect(roundTripMarkdown(saved)).toBe(expected)
  })

  it('falls back to 1 when the start is not a number', () => {
    // An HTML paste of <ol start="x"> parses its start as NaN.
    const editor = new Editor({
      element: null,
      extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
      content: {
        type: 'doc',
        content: [
          {
            type: 'orderedList',
            attrs: { start: Number.NaN },
            content: [
              {
                type: 'listItem',
                content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }]
              }
            ]
          }
        ]
      }
    })
    try {
      expect(editor.getMarkdown()).toBe('1. a')
    } finally {
      editor.destroy()
    }
  })
})

describe('rich markdown heading closing sequence', () => {
  it.each([
    ['Issue #', '# Issue \\#'],
    ['Issue ##', '# Issue \\##'],
    ['#', '# \\#'],
    ['C#', '# C#'],
    ['Title\t#', '# Title\t#'],
    ['Issue #1', '# Issue #1']
  ])('saves heading text %j so it reopens unchanged', (typed, expected) => {
    const saved = markdownAfterTextReplace('# Title', 'Title', typed)
    expect(saved).toBe(expected)
    expect(roundTripMarkdown(saved)).toBe(expected)
  })
})

describe('rich markdown heading line breaks', () => {
  it.each([
    ['Foo\nbar\n===', '# Foo bar'],
    ['Foo  \nbar\n---', '## Foo<br>bar'],
    ['$HOME  \n$PATH\n---', '## $HOME<br>$PATH'],
    ['Hello!  \n(2026)\n---', '## Hello!<br>(2026)'],
    ['<!--\nnote\n-->\nTitle\n===', '# <!--\nnote\n--> Title']
  ])('saves %j as one heading', (source, expected) => {
    // Why: text after a line break left the heading and reopened as a paragraph.
    expect(roundTripMarkdown(source)).toBe(expected)
    expect(roundTripMarkdown(expected)).toBe(expected)
  })

  it('stays in code mode when no node reads an HTML line back', () => {
    // Why: saving would write the internal envelope into the file in place of `<br>`.
    expect(getMarkdownRichModeUnsupportedReason('Thanks  \n<br>\n---')).toBe('html-or-jsx')
  })
})

describe('rich markdown table cell pipes', () => {
  const table = (cell: string): string => `| a | b |\n|---|---|\n| x | ${cell} |\n`

  it('keeps both list items when a command after a table contains a pipe', () => {
    // Why: the table swallowed the next line, so the first list item vanished.
    const markdown = `${table('z')}- Run \`npm test | tee test.log\`\n- Publish results\n`

    function parseAndSerialize(source: string): string {
      const editor = createTestEditor(source)
      try {
        const list = editor.state.doc.child(1)
        expect(list.type.name).toBe('bulletList')
        expect(list.children.map((item) => item.textContent)).toEqual([
          'Run npm test | tee test.log',
          'Publish results'
        ])
        return editor.getMarkdown()
      } finally {
        editor.destroy()
      }
    }

    const saved = parseAndSerialize(markdown)
    parseAndSerialize(saved)
  })

  function cellTexts(markdown: string): string[][] {
    const editor = createTestEditor(markdown)
    try {
      const rows: string[][] = []
      editor.state.doc.descendants((node) => {
        if (node.type.name === 'tableRow') {
          const cells: string[] = []
          node.forEach((cell) => cells.push(cell.textContent))
          rows.push(cells)
        }
      })
      return rows
    } finally {
      editor.destroy()
    }
  }

  it.each([
    ['`alpha-beta`', 'alpha\\|beta'],
    ['\\``alpha-beta`', '`alpha\\|beta']
  ])('keeps a literal pipe typed into table code in %s', (input, expected) => {
    const saved = markdownAfterTextReplace(table(input), '-', '\\|')
    expect(cellTexts(saved).at(-1)).toEqual(['x', expected])
    expect(getMarkdownRichModeUnsupportedReason(saved)).toBeNull()
    expect(roundTripMarkdown(saved)).toBe(saved)
    expect(markdownAfterTextReplace(saved, '\\|', '-')).toContain('`alpha-beta`')
  })

  it.each([
    ['a typed pipe', table('z'), 'z', 'z | w', '| x   | z \\| w |', 'z | w'],
    ['an escaped pipe', table('z \\| w'), 'z', 'q', '| x   | q \\| w |', 'q | w'],
    ['a pipe in a code span', table('`a | b`'), 'a | b', 'a | c', '| x   | `a \\| c` |', 'a | c'],
    [
      'a pipe after an escaped backslash',
      table('a\\\\\\|b'),
      'a',
      'a',
      '| x   | a\\\\\\|b |',
      'a\\|b'
    ]
  ])('keeps %s inside its cell', (_name, source, search, replacement, row, cell) => {
    const markdown = markdownAfterTextReplace(source, search, replacement)
    expect(markdown.split('\n').at(-1)).toBe(row)
    expect(cellTexts(markdown).at(-1)).toEqual(['x', cell])
  })

  it.each([
    ['a document link alias', table('[[guide|Guide]]'), '| x   | [[guide|Guide]] |'],
    [
      'a pipe in an html attribute',
      table('<span title="a|b">x</span>'),
      '| x   | <span title="a|b">x</span> |'
    ],
    [
      'a pipe beside a document link',
      table('a \\| [[guide|Guide]]'),
      '| x   | a \\| [[guide|Guide]] |'
    ],
    [
      'a pipe in a superscript link label',
      table('<sup><a href="https://x/a|b">l|m</a></sup>'),
      '| x   | <sup><a href="https://x/a|b">l|m</a></sup> |'
    ],
    [
      'a pipe in a code span holding html',
      table('`<b title="a|b">`'),
      '| x   | `<b title="a\\|b">` |'
    ],
    [
      'a pipe after a longer backtick run in a code span',
      table('``a```b<span title="x\\|y">``'),
      '| x   | `a```b<span title="x\\|y">` |'
    ]
  ])('does not rewrite %s', (_name, source, row) => {
    const once = roundTripMarkdown(source)
    expect(once.split('\n').at(-1)).toBe(row)
    expect(roundTripMarkdown(once)).toBe(once)
    expect(cellTexts(once).at(-1)).toHaveLength(2)
  })

  describe('after an edit to another cell in the row', () => {
    it('preserves whitespace in inline code across cells', () => {
      const saved = markdownAfterTextReplace(table('`a  b\tc`'), 'x', 'y')
      expect(cellTexts(saved).at(-1)).toEqual(['y', 'a  b\tc'])
    })

    it.each([
      ['an uppercase superscript link', '<SUP><a href="https://x/a|b">l|m</a></SUP>'],
      ['a superscript link with a spaced closer', '<sup><a href="https://x/a|b">l|m</a></sup >'],
      ['an escaped document link opener', '\\[[a\\|b\\]](u)']
    ])('keeps %s byte-identical', (_name, cell) => {
      const saved = markdownAfterTextReplace(table(cell), 'x', 'y')
      expect(saved.split('\n').at(-1)).toBe(`| y   | ${cell} |`)
      expect(cellTexts(saved).at(-1)).toHaveLength(2)
    })
  })
})

describe('rich markdown merged table cells', () => {
  it('keeps every value under its heading', () => {
    const editor = createTestEditor('x')
    try {
      editor.commands.setContent(
        `<table>
          <tr><th rowspan="2">Region</th><th colspan="3">Sales</th></tr>
          <tr><th>2023</th><th colspan="2">2024</th></tr>
          <tr><td colspan="2">Total</td><td colspan="2">32</td></tr>
        </table>`
      )
      expect(editor.getMarkdown()).toBe(
        [
          '',
          '| Region | Sales |      |',
          '| ------ | ----- | ---- |',
          '|        | 2023  | 2024 |',
          '| Total  |       | 32   |',
          ''
        ].join('\n')
      )
    } finally {
      editor.destroy()
    }
  })
})

describe('rich markdown linked images', () => {
  it.each([
    [
      '[![CI](b.svg)](https://a.b/ci) [![npm](n.svg)](<https://a.b/my pkg> "Say \\"hi\\"")',
      '[![CI](b.svg)](https://a.b/ci) [![npm](n.svg)](https://a.b/my%20pkg "Say \\"hi\\"")'
    ],
    [
      '[![a](i.png)x](https://a.b "Say \\"hi\\"")',
      '[![a](i.png)](https://a.b "Say \\"hi\\"")[x](https://a.b "Say \\"hi\\"")'
    ],
    [
      '[text ![a](i.png)](https://a.b) plain',
      '[text](https://a.b) [![a](i.png)](https://a.b) plain'
    ]
  ])('keeps the target of %j without linking its neighbours', (source, expected) => {
    expect(roundTripMarkdown(source)).toBe(expected)
    expect(roundTripMarkdown(expected)).toBe(expected)
  })
})

describe('rich markdown links around inline HTML', () => {
  it.each([
    '[<img src="logo.svg" alt="Logo" />](https://a.b)',
    '# Docs [<img width="100" src="logo.svg">](https://a.b/docs "Home")',
    'See [<b>bold</b> text](https://a.b) and [<img src="i.png">](https://a.b/i) here.',
    '<b>bold</b> next to [text](https://a.b)'
  ])('keeps the link in %j', (source) => {
    expect(roundTripMarkdown(source)).toBe(source)
  })

  // Rich mode opens these files, so an envelope left in a link target is saved into them.
  it.each([
    'Get [<kbd>Guide</kbd>](<My Guide.pdf>) here.',
    'See [<b>bold</b>]([[Doc]]) here.',
    'See [<b>bold</b>](a.md "[[Doc]]") here.'
  ])('keeps the target of %j as written', (source) => {
    expect(roundTripMarkdown(source)).toBe(source)
    expect(getMarkdownRichModeUnsupportedReason(source)).toBeNull()
  })

  it.each([
    ['[x]([[Doc]])', '[x]([[Doc]])'],
    ['[x]([[a)b]])', '[x]([[a)b]])'],
    ['[**b**](<guide.pdf>)', '[**b**](guide.pdf)'],
    ['![a](<b.png> "[[Doc]]")', '![a](b.png "[[Doc]]")'],
    ['https://a.b/c<br>next', '[https://a.b/c](https://a.b/c)<br>next'],
    ['<https://a.b/[[Doc]]>', '[https://a.b/\\[\\[Doc\\]\\]](https://a.b/[[Doc]])'],
    ['> [r]: <guide.pdf>\n\n[x][r]', '\n\n[x](guide.pdf)'],
    ['> [r]: a.md "[[Doc]]"\n\n[x][r]', '\n\n[x](a.md "[[Doc]]")']
  ])('saves the target of %j, not its envelope', (source, expected) => {
    expect(getMarkdownRichModeUnsupportedReason(source)).toBeNull()
    expect(markdownAfterTextReplace(`${source} Before`, 'Before', 'Edited')).toBe(
      `${expected} Edited`
    )
  })
})

describe('rich markdown underline', () => {
  it('keeps saved underlines and reads no underline between the pluses of other text', () => {
    const source =
      '++under **bold**++ C++ and C++, `gcc-c++` (or `CXX=g++-13`), un++believ++able C++14 and C++draft [C++17](https://a.b), i++, j++'
    const editor = new Editor({
      element: null,
      extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
      content: source,
      contentType: 'markdown'
    })
    try {
      expect(editor.getMarkdown()).toBe(source)
      expect(editor.getHTML().match(/<u>.*?<\/u>/g)).toEqual([
        '<u>under </u>',
        '<u>bold</u>',
        '<u>believ</u>'
      ])
    } finally {
      editor.destroy()
    }
  })
})

describe('rich markdown entity references', () => {
  it.each([
    ['a&nbsp;b &mdash; &copy; &#123; &#x41;', 'a\u00a0b — © { A'],
    ['&#60;b&#62; &#38;copy; &copycat; a&#10;b', '&lt;b&gt; &amp;copy; &amp;copycat; a&amp;#10;b'],
    ['&#36;x&#36; a&#64;b.co www&#46;b.co', '&amp;#36;x&amp;#36; a&amp;#64;b.co www&amp;#46;b.co'],
    ['C&#43;&#43; and C&#43;&#43;', 'C&amp;#43;&amp;#43; and C&amp;#43;&amp;#43;'],
    ['&nbsp;&nbsp;', '&#160;&#160;'],
    ['x\n\n&nbsp;&nbsp;', 'x\n\n&#160;&#160;'],
    ['&emsp;x **a**&nbsp;b', '\u2003x **a**\u00a0b'],
    ['# &nbsp;x&nbsp;', '# &#160;x&#160;'],
    ['1. &nbsp;x\n2. y&nbsp;', '1. &#160;x\n2. y&#160;'],
    ['a **&nbsp;b&nbsp;** c', 'a **&#160;b&#160;** c'],
    ['`&copy;` [&nbsp;](https://a.b)', '`&copy;` [&#160;](https://a.b)']
  ])('reads the references in %j as their characters', (source, expected) => {
    expect(roundTripMarkdown(source)).toBe(expected)
    expect(roundTripMarkdown(expected)).toBe(expected)
  })
})
