// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { commitRichMarkdownSerialization } from '../../rich-markdown/document/rich-markdown-serialization-commit'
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

function markdownAfterTypingBesideImage(content: string, typed: string): string {
  const editor = createTestEditor(content)

  try {
    let after = -1
    editor.state.doc.descendants((node, pos) => {
      if (after === -1 && node.type.name === 'image') {
        after = pos + node.nodeSize
      }
    })
    if (after === -1) {
      throw new Error('Missing image node')
    }
    editor.view.dispatch(editor.state.tr.insertText(typed, after, after))
    return editor.getMarkdown().trimEnd()
  } finally {
    editor.destroy()
  }
}

describe('rich markdown round trip', () => {
  it.each([
    ['./Setup Guide.md', './Setup%20Guide.md'],
    ['./Setup Guide).md', './Setup%20Guide\\).md'],
    ['./Setup (draft).md', './Setup%20(draft).md'],
    ['./Setup\\\\(draft).md', './Setup\\\\(draft).md']
  ])('saves a link to %s as a destination that reads back', (href, saved) => {
    expect(roundTripMarkdown(`See [the guide](<${href}>).`)).toBe(`See [the guide](${saved}).`)
    expect(roundTripMarkdown(`See [the guide](${saved}).`)).toBe(`See [the guide](${saved}).`)
    expect(roundTripMarkdown(`[ref]: <${href}>\n\nSee [the guide][ref].`)).toBe(
      `See [the guide](${saved}).`
    )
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

  it('preserves an image in a details summary across an edit', () => {
    expect(
      markdownAfterTextReplace(
        '<details><summary>Toggle ![i](x.png)</summary><p>Body</p></details>\n',
        'Toggle',
        'Switch'
      )
    ).toBe(
      '<details class="orca-details">\n<summary>Switch ![i](x.png)</summary>\n\nBody\n\n</details>'
    )
  })

  it('keeps nested toggle bodies editable rather than inert raw html', () => {
    const markdown = markdownAfterTextReplace(
      [
        '<details class="orca-details" open>',
        '<summary>Outer</summary>',
        '',
        '<details class="orca-details" open>',
        '<summary>Inner</summary>',
        '',
        'Body',
        '',
        '</details>',
        '',
        '</details>',
        ''
      ].join('\n'),
      'Body',
      'Edited body'
    )
    expect(markdown).toContain('Edited body')
  })

  it('keeps inline formatting and HTML after a fenced block in a tight list', () => {
    const source = '- Run\n  ```js\n  call()\n  ```\n  Check **bold** and List<T>.'
    expect(roundTripMarkdown(source)).toBe(
      '- Run\n  ```js\n  call()\n  ```\n\n  Check **bold** and List<T>.'
    )
  })

  it('keeps a cleared first list item as an empty item after reopening', () => {
    expect(roundTripMarkdown(markdownAfterTextReplace('- a\n- b\n', 'a', ''))).toBe('- \n- b')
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

  it('preserves a standalone image as its own block', () => {
    expect(roundTripMarkdown('Intro\n\n![shot](shot.png)\n\nOutro\n')).toBe(
      'Intro\n\n![shot](shot.png)\n\nOutro'
    )
    // Standalone images must stay in paragraphs so adjacent typing joins the same block.
    expect(markdownAfterTypingBesideImage('Intro\n\n![shot](shot.png)\n\nOutro\n', 'X')).toBe(
      'Intro\n\n![shot](shot.png)X\n\nOutro'
    )
  })

  it('keeps fences indented up to three spaces, as inside a list item', () => {
    const listFence = '- step\n\n    ```tsx\n    <Image src="a" />\n    ```\n'
    expect(roundTripMarkdown(listFence)).toBe('- step\n  ```tsx\n  <Image src="a" />\n  ```')
    expect(getMarkdownRichModeUnsupportedReason(listFence)).toBeNull()
    expect(roundTripMarkdown('  ```ts\n  const a = 1\n  ```\n')).toBe('```ts\nconst a = 1\n```')
  })

  it('passes later fenced code through verbatim after a fence that directly follows a paragraph', () => {
    const markdown = 'Intro\n```text\na\n```\n\nBetween\n\n```java\nList<T> items;\n```\n'
    expect(encodeRawMarkdownHtmlForRichEditor(markdown, createRichMarkdownEditorCodec())).toBe(
      markdown
    )
  })

  it('does not close a fence on a fence line that carries an info string', () => {
    for (const markdown of [
      '```text\na\n```java\nList<T> items;\n```\n',
      'Plan:\n```markdown\nHere is code:\n```tsx\nconst x = <div/>\n```\n```\n'
    ]) {
      expect(encodeRawMarkdownHtmlForRichEditor(markdown, createRichMarkdownEditorCodec())).toBe(
        markdown
      )
    }
  })

  it('does not open a fence on a backtick fence line whose info string holds a backtick', () => {
    const encoded = encodeRawMarkdownHtmlForRichEditor(
      '```js``` is inline\n<b>x</b>\n\n```\nList<T>\n```\n',
      createRichMarkdownEditorCodec()
    )
    expect(encoded.endsWith('\n\n```\nList<T>\n```\n')).toBe(true)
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

  it('keeps HTML inside a multi-backtick code span from disabling rich mode', () => {
    const markdown = `${'word '.repeat(11_000)}\n\nUse \`\` \`<div>\` \`\` to show a tag.\n`
    expect(markdown.length).toBeGreaterThan(50_000)
    expect(getMarkdownRichModeUnsupportedReason(markdown)).toBeNull()
  })

  it('keeps an HTML comment with inline code in it from disabling rich mode', () => {
    const markdown = '## Summary\n\n<!-- write `N/A` here -->\n\nBody.\n'
    expect(roundTripMarkdown(markdown)).toBe(markdown.trimEnd())
    expect(getMarkdownRichModeUnsupportedReason(markdown)).toBeNull()

    const large = `${'word '.repeat(11_000)}\n\n${markdown}`
    expect(getMarkdownRichModeUnsupportedReason(large)).toBeNull()
  })

  it('keeps a CRLF multi-line HTML comment beside inline code from disabling rich mode', () => {
    const markdown = '## Summary\r\n\r\n<!--\r\nWrite N/A here.\r\n-->\r\n\r\nRun `pnpm test`.\r\n'
    expect(getMarkdownRichModeUnsupportedReason(markdown)).toBeNull()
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

  it('does not read a tag opener in inline code as embedded HTML', () => {
    const markdown = '<br>\n\nUse `<T extends` keyword\n\n* item > x\n'
    expect(getMarkdownRichModeUnsupportedReason(markdown)).toBeNull()

    const large = `${'word '.repeat(11_000)}\n\n${markdown}`
    expect(getMarkdownRichModeUnsupportedReason(large)).toBeNull()
  })

  it('ignores an unpaired comment opener in inline code before a later -->', () => {
    const markdown = 'Type `<!--` to start a comment.\n\nThen close it with -->.\n'
    expect(getMarkdownRichModeUnsupportedReason(markdown)).toBeNull()
  })

  it('treats footnote definitions indented up to three spaces as footnotes', () => {
    expect(getMarkdownRichModeUnsupportedReason('Text[^1].\n\n   [^1]: note\n')).toBe('footnotes')
  })

  it('treats reference definitions indented up to three spaces as reference links', () => {
    expect(
      getMarkdownRichModeUnsupportedReason('See [docs].\n\n   [docs]: https://example.com\n')
    ).toBe('reference-links')
  })

  it('ends an inline code span search at a fence line', () => {
    const markdown =
      'Press ` to open the console:\n```js\nconst s = `hi ${x}`\n```\n\n<div>y</div>\n\nUse List<T> `a<b>`.\n'
    const codec = createRichMarkdownEditorCodec()
    const encoded = encodeRawMarkdownHtmlForRichEditor(markdown, codec)
    expect(encoded).toContain('\n```js\nconst s = `hi ${x}`\n```\n\n')
    expect(encoded).toContain(codec.transport.create('inline-html', '<div>'))
    expect(
      encoded.endsWith(`Use List${codec.transport.create('inline-html', '<T>')} \`a<b>\`.\n`)
    ).toBe(true)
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

  it.each([
    ['a normal block', '```js\nconst a = 1\n```'],
    ['inline backticks in code', '```js\nconst s = `a` + ``b``\n```'],
    ['a backtick run that is not at the start of a line', '```md\nuse ``` mid-line\n```'],
    ['an opening fence line with an info string', '```md\n```js\nfoo\n```']
  ])('leaves %s with a three backtick fence', (_name, source) => {
    expect(roundTripMarkdown(source)).toBe(source)
  })
})

describe('rich markdown ordered list start numbers', () => {
  it.each([
    ['0. zero\n1. one', '0. zero\n1. one'],
    ['0) zero\n1) one', '0. zero\n1. one'],
    ['- parent\n  0. zero\n  1. one', '- parent\n  0. zero\n  1. one'],
    ['1. one\n   0. zero\n   1. one', '1. one\n   0. zero\n   1. one'],
    ['1. one\n2. two', '1. one\n2. two'],
    ['3. three\n4. four', '3. three\n4. four']
  ])('keeps the first number of %j across two saves', (markdown, expected) => {
    const once = roundTripMarkdown(markdown)
    expect(once).toBe(expected)
    expect(roundTripMarkdown(once)).toBe(expected)
  })

  it.each([
    [' 9. Run tests\n10. Publish\n11. Verify', '9. Run tests\n10. Publish\n11. Verify'],
    [
      '1. Release\n\n    9. Run tests\n   10. Publish\n   11. Verify\n2. Done',
      '1. Release\n   9. Run tests\n   10. Publish\n   11. Verify\n2. Done'
    ],
    ['  1. a\n1. b\n2. c', '1. a\n2. b\n3. c'],
    [' 1. a\n2. b\n 3. c', '1. a\n2. b\n3. c']
  ])('keeps every ordered item in %j through a round trip', (markdown, expected) => {
    const saved = roundTripMarkdown(markdown)
    expect(saved).toBe(expected)
    expect(roundTripMarkdown(saved)).toBe(expected)
  })

  it.each([
    ['LF', '\n'],
    ['CRLF', '\r\n']
  ])('keeps every step when converting and saving a right-aligned %s list', (_, eol) => {
    const source = [' 9. Run tests', '10. Publish', '11. Verify'].join(eol)
    const editor = createTestEditor(source)
    try {
      const refs = {
        originalSourceRef: { current: source },
        baseCanonicalRef: { current: editor.getMarkdown() },
        lastCommittedMarkdownRef: { current: source }
      }
      editor.commands.toggleBulletList()
      const { markdown } = commitRichMarkdownSerialization(editor, refs, roundTripMarkdown)
      expect(markdown).toBe([' - Run tests', '- Publish', '- Verify'].join(eol))
      expect(roundTripMarkdown(markdown)).toBe('- Run tests\n- Publish\n- Verify')
    } finally {
      editor.destroy()
    }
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

describe('rich markdown table cell pipes', () => {
  const table = (cell: string): string => `| a | b |\n|---|---|\n| x | ${cell} |\n`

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
    const superscriptLink = (href: string, label: string): string =>
      `<sup><a href="${href}">${label}</a></sup>`
    const savedRow = (markdown: string): string | undefined =>
      markdownAfterTextReplace(markdown, 'x', 'y').split('\n').at(-1)

    it('preserves whitespace in inline code across cells', () => {
      const saved = markdownAfterTextReplace(table('`a  b\tc`'), 'x', 'y')
      expect(cellTexts(saved).at(-1)).toEqual(['y', 'a  b\tc'])
    })

    it('keeps a superscript link label after a code span holding its source', () => {
      const cell = `\`${superscriptLink('https://x/a\\|b', 'l\\|m')}\` ${superscriptLink('https://x/a|b', 'l|m')}`
      expect(savedRow(table(cell))).toBe(`| y   | ${cell} |`)
    })

    it('keeps superscript links between typed backticks', () => {
      const first = superscriptLink('https://x/1', 'o|n')
      const second = superscriptLink('https://x/a|b', 'l|m')
      const withOpeningTick = markdownAfterTextReplace(table(`q ${first} r ${second}`), 'q', '`')
      const typed = markdownAfterTextReplace(withOpeningTick, 'r', '`')
      const cell = `\\\` ${first} \\\` ${second}`
      expect(typed.split('\n').at(-1)).toBe(`| x   | ${cell} |`)
      expect(savedRow(typed)).toBe(`| y   | ${cell} |`)
    })

    it('keeps inline html between escaped backticks in its own cell', () => {
      const row = '\\` | \\` <span title="p|q">k</span> \\` |'
      expect(savedRow(`| a | b |\n|---|---|\n| x ${row}\n`)).toBe(`| y ${row}`)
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

  it('keeps an escaped pipe when the table is serialized without edits', () => {
    const once = roundTripMarkdown(table('x \\| y'))
    expect(once.split('\n').at(-1)).toBe('| x   | x \\| y |')
    expect(roundTripMarkdown(once)).toBe(once)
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

describe('fenced code after prose in a list item', () => {
  function textParents(content: string, text: string): string[] {
    const editor = createTestEditor(content)
    try {
      const parents: string[] = []
      editor.state.doc.descendants((node, pos) => {
        if (node.isText && node.text === text) {
          const $pos = editor.state.doc.resolve(pos)
          const names: string[] = []
          for (let depth = 1; depth <= $pos.depth; depth += 1) {
            names.push($pos.node(depth).type.name)
          }
          parents.push(names.join('>'))
        }
      })
      return parents
    } finally {
      editor.destroy()
    }
  }

  function codeBlocks(content: string): { text: string; path: string }[] {
    const editor = createTestEditor(content)
    try {
      const blocks: { text: string; path: string }[] = []
      editor.state.doc.descendants((node, pos) => {
        if (node.type.name === 'codeBlock') {
          const $pos = editor.state.doc.resolve(pos)
          const names: string[] = []
          for (let depth = 1; depth <= $pos.depth; depth += 1) {
            names.push($pos.node(depth).type.name)
          }
          blocks.push({ text: node.textContent, path: names.join('>') })
        }
      })
      return blocks
    } finally {
      editor.destroy()
    }
  }

  function expectOneCodeBlock(content: string, code: string, list: string): void {
    const blocks = codeBlocks(content)
    expect(blocks.map((block) => block.text)).toEqual([code])
    expect(blocks[0].path.startsWith(`${list}>listItem`)).toBe(true)
  }

  it.each([
    ['1.', '1. a\n   ```js\n   x = 1\n   ```', 'x = 1'],
    ['2)', '2) a\n   ```js\n   x = 1\n   ```', 'x = 1'],
    ['10.', '10. a\n    ```js\n    x = 1\n    ```', 'x = 1'],
    ['1. after a blank line', '1. a\n\n   ```js\n   x = 1\n   ```', 'x = 1'],
    ['1. indented code', '1. a\n   ```py\n   if x:\n       y = 1\n   ```', 'if x:\n    y = 1'],
    ['bullet control', '- a\n  ```js\n  x = 1\n  ```', 'x = 1'],
    ['bullet blank-line control', '- a\n\n  ```js\n  x = 1\n  ```', 'x = 1'],
    ['text before code on later lines', '1. a\n   b\n   ```js\n   x = 1\n   ```', 'x = 1'],
    ['a shallow line before the fence', '1. a\n b\n   ```js\n   x\n     ```\n   after', 'x'],
    ['a deep line before the fence', '1. a\n     b\n   ```js\n   x\n   ```', 'x'],
    ['a right-aligned list', ' 9. a\n    ```js\n    x\n      y\n    ```\n10. b', 'x\n  y']
  ])('keeps the code of %s stable over two saves', (_name, markdown, code) => {
    const list = markdown.startsWith('-') ? 'bulletList' : 'orderedList'
    expectOneCodeBlock(markdown, code, list)
    const once = roundTripMarkdown(markdown)
    const twice = roundTripMarkdown(once)
    expectOneCodeBlock(once, code, list)
    expect(twice).toBe(once)
  })

  it.each([
    ['1.', '1. one\n\n   ```js\n   a\n   b\n   ```\n2. two', '   Qa\n   b\n'],
    ['10.', '10. one\n\n    ```js\n    a\n    b\n    ```\n11. two', '    Qa\n    b\n'],
    ['bullet control', '- one\n\n  ```js\n  a\n  b\n  ```\n- two', '  Qa\n  b\n']
  ])(
    'writes untouched code lines of %s at their file indent after an edit in the block',
    (_name, markdown, lines) => {
      expect(markdownAfterTextReplace(markdown, 'a', 'Qa')).toContain(lines)
    }
  )

  it.each([
    ['1.', '1. a\n   - [ ] step\n   ```python\n   x = 1\n\n   y = 2\n   ```', 'x = 1\n\ny = 2'],
    [
      '10.',
      '10. a\n    - [ ] step\n    ```python\n    x = 1\n\n    y = 2\n    ```',
      'x = 1\n\ny = 2'
    ],
    ['2)', '2) a\n   - [ ] step\n   ```python\n   x = 1\n\n   y = 2\n   ```', 'x = 1\n\ny = 2'],
    [
      'a fence with the blank line as its first line',
      '1. a\n   - [ ] step\n   ```\n\n   y = 2\n   ```',
      '\ny = 2'
    ],
    [
      'a second task after the fence',
      '1. a\n   - [ ] step\n   ```python\n   x = 1\n\n   y = 2\n   ```\n   - [ ] two',
      'x = 1\n\ny = 2'
    ],
    [
      'a task-like line inside the fence',
      '1. a\n   - [ ] step\n   ```\n   - [ ] x\n\n   y\n   ```',
      '- [ ] x\n\ny'
    ],
    [
      'indented code',
      '1. a\n   - [ ] step\n   ```py\n   if x:\n       y = 1\n\n   z\n   ```',
      'if x:\n    y = 1\n\nz'
    ],
    [
      'a fence after a blank line',
      '1. a\n   - [ ] step\n\n   ```python\n   x = 1\n   ```',
      'x = 1'
    ],
    [
      'a fence with a blank line inside after a blank line',
      '1. a\n   - [ ] step\n\n   ```python\n   x = 1\n\n   y = 2\n   ```',
      'x = 1\n\ny = 2'
    ],
    [
      'a tilde fence',
      '1. a\n   - [ ] step\n   ~~~python\n   x = 1\n\n   y = 2\n   ~~~',
      'x = 1\n\ny = 2'
    ],
    [
      'yaml one column shallower than the task under 1.',
      '1. Apply this\n   - [x] reviewed\n  ```yaml\n  a:\n   b: 1\n  ```',
      'a:\n b: 1'
    ],
    [
      'yaml one column shallower than the task under 10.',
      '10. Apply this\n    - [x] reviewed\n   ```yaml\n   a:\n    b: 1\n   ```',
      'a:\n b: 1'
    ],
    [
      'a diff context line one column shallower than the task under 1.',
      '1. Apply this\n   - [x] reviewed\n  ```diff\n   context\n  -old\n  +new\n  ```',
      ' context\n-old\n+new'
    ],
    [
      'a diff context line one column shallower than the task under 10.',
      '10. Apply this\n    - [x] reviewed\n   ```diff\n    context\n   -old\n   +new\n   ```',
      ' context\n-old\n+new'
    ],
    [
      'code deeper than the content column under 1.',
      '1. Apply this\n   - [x] reviewed\n   ```yaml\n     a:\n      b: 1\n   ```',
      '  a:\n   b: 1'
    ],
    ['code shallower than its fence', '1. a\n   - [ ] step\n     ```\n   npm i\n     ```', 'npm i']
  ])('keeps one code block after a task for %s over two saves', (_name, markdown, code) => {
    expectOneCodeBlock(markdown, code, 'orderedList')
    const once = roundTripMarkdown(markdown)
    expectOneCodeBlock(once, code, 'orderedList')
    expect(roundTripMarkdown(once)).toBe(once)
  })

  it('keeps the next task a sibling when a code line looks like a deeper closing fence', () => {
    const markdown = '1. a\n   - [ ] one\n   ```\n         ```\n   x\n   ```\n   - [ ] two'
    const sibling = 'orderedList>listItem>taskList>taskItem>paragraph'
    expect(textParents(markdown, 'two')).toEqual([sibling])
    const once = roundTripMarkdown(markdown)
    expect(textParents(once, 'two')).toEqual([sibling])
    expect(roundTripMarkdown(once)).toBe(once)
  })

  it.each([
    ['below a task', '1. a\n   - [ ] one\n         ```\n         x\n    - [ ] two'],
    ['below a nested item', '1. a\n   - [ ] one\n     - sub\n           ```\n    - [ ] two']
  ])('keeps the next task a sibling after an over-indented fence line %s', (_name, markdown) => {
    const sibling = 'orderedList>listItem>taskList>taskItem>paragraph'
    expect(textParents(markdown, 'two')).toEqual([sibling])
    const once = roundTripMarkdown(markdown)
    expect(textParents(once, 'two')).toEqual([sibling])
    expect(roundTripMarkdown(once)).toBe(once)
  })

  it('keeps a fence inside a nested item of a task, with a task-like code line', () => {
    const markdown =
      '1. a\n   - [ ] one\n     - sub\n       - deep\n\n         ```\n         x\n    - [ ] y\n         ```\n   - [ ] two'
    expect(codeBlocks(markdown).map((block) => block.text)).toHaveLength(1)
    const sibling = 'orderedList>listItem>taskList>taskItem>paragraph'
    expect(textParents(markdown, 'two')).toEqual([sibling])
  })

  it.each([
    ['1. lazy line', '1. a\n   - [ ] one\n   continuation', true],
    ['10. lazy line', '10. a\n    - [ ] one\n    continuation', true],
    ['2) lazy line', '2) a\n   - [ ] one\n   continuation', true],
    ['lazy line after two tasks', '1. a\n   - [ ] one\n   - [x] two\n   continuation', true],
    [
      'lazy line after a blank line between tasks',
      '1. a\n   - [ ] one\n\n   - [ ] two\n   continuation',
      true
    ],
    ['1. after a blank line', '1. a\n   - [ ] one\n\n   continuation', false],
    [
      'after a blank line following two tasks',
      '1. a\n   - [ ] one\n   - [ ] two\n\n   continuation',
      false
    ],
    ['10. after a blank line', '10. a\n    - [ ] one\n\n    continuation', false],
    ['after a blank line below a shallow line', '1. a\n b\n   - [ ] one\n\n   continuation', false]
  ])(
    'puts text after a task of %s in the right block over two saves',
    (_name, markdown, inTask) => {
      const expected = inTask
        ? 'orderedList>listItem>taskList>taskItem>paragraph'
        : 'orderedList>listItem>paragraph'
      expect(textParents(markdown, 'continuation')).toEqual([expected])
      const once = roundTripMarkdown(markdown)
      expect(textParents(once, 'continuation')).toEqual([expected])
      expect(roundTripMarkdown(once)).toBe(once)
    }
  )

  it.each(['# h', '> q', '- b\n     - c', '---', '$$\n   x\n   $$'])(
    'keeps %j after a task and a blank line stable over two saves',
    (block) => {
      const once = roundTripMarkdown(`1. a\n   - [ ] one\n\n   ${block}`)
      expect(roundTripMarkdown(once)).toBe(once)
    }
  )

  it('keeps an ordered list without code unchanged', () => {
    const markdown = '1. a\n2. b'
    expect(roundTripMarkdown(markdown)).toBe(markdown)
  })

  it.each([
    ['1. a\n   - [ ] one\n   - [x] two\n2. b'],
    ['1. a\n\n   - [ ] one\n   - [x] two'],
    ['10. a\n    - [ ] one\n    - [x] two'],
    ['2) a\n   - [ ] one\n   - [x] two'],
    [' 9. a\n    - [ ] one\n    - [x] two\n10. b']
  ])('keeps sibling tasks under an ordered item stable: %j', (markdown) => {
    const once = roundTripMarkdown(markdown)
    expect(roundTripMarkdown(once)).toBe(once)
    expect(once.match(/\[[ x]\]/g)).toHaveLength(2)
    expect(once.split('\n').filter((line) => /\[[ x]\]/.test(line))).toHaveLength(2)
  })
})
