import { describe, expect, it } from 'vitest'
import { Editor, type JSONContent } from '@tiptap/core'
import { encodeRawMarkdownHtmlForRichEditor } from '../../rich-markdown/raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../../rich-markdown/schema/rich-markdown-extensions'
import { createRichMarkdownEditorCodec } from '../../rich-markdown/document/rich-markdown-source-transport'
import { getMarkdownRichModeUnsupportedReason } from './markdown-rich-mode'

function createTestEditor(markdown: string): Editor {
  const codec = createRichMarkdownEditorCodec()
  return new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(markdown, codec),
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

describe('rich markdown multi-line setext heading', () => {
  it.each([
    'Foo\nbar\n===',
    'Foo\nbar\n---',
    '*Foo\nbar* baz #\n===',
    'Foo  \nbar\n===',
    '\\- Foo\n\\---\n==='
  ])('saves %j unchanged', (markdown) => {
    expect(roundTripMarkdown(markdown)).toBe(markdown)
  })

  const twoLineHeading = (level: number): JSONContent => ({
    type: 'heading',
    attrs: { level },
    content: [{ type: 'text', text: 'Foo' }, { type: 'hardBreak' }, { type: 'text', text: 'bar' }]
  })
  const paragraph: JSONContent = { type: 'paragraph', content: [{ type: 'text', text: 'a' }] }

  it.each<[string, JSONContent, string]>([
    [
      'bullet item H1',
      { type: 'bulletList', content: [{ type: 'listItem', content: [twoLineHeading(1)] }] },
      '- # Foo  \nbar'
    ],
    [
      'bullet item H2',
      { type: 'bulletList', content: [{ type: 'listItem', content: [twoLineHeading(2)] }] },
      '- ## Foo  \nbar'
    ],
    [
      'bullet item H2 after a paragraph',
      {
        type: 'bulletList',
        content: [{ type: 'listItem', content: [paragraph, twoLineHeading(2)] }]
      },
      '- a\n  ## Foo  \n  bar'
    ],
    [
      'task item H2',
      {
        type: 'taskList',
        content: [{ type: 'taskItem', attrs: { checked: false }, content: [twoLineHeading(2)] }]
      },
      '- [ ] ## Foo  \n  bar'
    ]
  ])('keeps the ATX output for a %s', (_name, list, expected) => {
    const editor = new Editor({
      element: null,
      extensions: createRichMarkdownExtensions({ codec: createRichMarkdownEditorCodec() }),
      content: { type: 'doc', content: [list] }
    })
    try {
      expect(editor.getMarkdown().trimEnd()).toBe(expected)
    } finally {
      editor.destroy()
    }
  })
})
