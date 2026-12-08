import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import { commitRichMarkdownSerialization } from '../../rich-markdown/document/rich-markdown-serialization-commit'
import { encodeRawMarkdownHtmlForRichEditor } from '../../rich-markdown/raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../../rich-markdown/schema/rich-markdown-extensions'
import { createRichMarkdownEditorCodec } from '../../rich-markdown/document/rich-markdown-source-transport'
import { getMarkdownRichModeUnsupportedReason } from './markdown-rich-mode'

function roundTripMarkdown(content: string): string {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(content, codec),
    contentType: 'markdown'
  })

  try {
    // Serialization can match byte-for-byte while schema-invalid content crashes on the next edit; check the document too.
    editor.state.doc.check()
    return editor.getMarkdown().trimEnd()
  } finally {
    editor.destroy()
  }
}

function textAfterOpening(content: string): string {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(content, codec),
    contentType: 'markdown'
  })

  try {
    return editor.state.doc.textContent
  } finally {
    editor.destroy()
  }
}

function markdownAfterTextReplace(content: string, search: string, replacement: string): string {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(content, codec),
    contentType: 'markdown'
  })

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
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(content, codec),
    contentType: 'markdown'
  })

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

describe('rich markdown HTML entities', () => {
  it.each([
    ['a&nbsp;b', 'a\u00a0b', 'a\u00a0b'],
    ['Copyright &copy; 2024', 'Copyright \u00a9 2024', 'Copyright \u00a9 2024'],
    ['a &mdash; c', 'a \u2014 c', 'a \u2014 c'],
    ['&#123; and &#x41;', '{ and A', '{ and A'],
    ['&hellip;&#8212;', '\u2026\u2014', '\u2026\u2014'],
    [
      '# Q&amp;A &copy;\n\n- item&nbsp;1\n\n> [a&copy;](https://x.test)',
      'Q&A \u00a9item\u00a01a\u00a9',
      '# Q&A \u00a9\n\n- item\u00a01\n\n> [a\u00a9](https://x.test)'
    ],
    ['a\n\n&nbsp;\n\nb', 'a\u00a0b', 'a\n\n&nbsp;\n\nb'],
    ['a\n\n&nbsp;&nbsp;\n\nb', 'a\u00a0\u00a0b', 'a\n\n&nbsp;&nbsp;\n\nb'],
    ['1 &#38; 2', '1 & 2', '1 & 2'],
    ['&#60;b&#62;', '<b>', '&lt;b&gt;']
  ])('shows %j decoded and keeps it stable across saves', (source, shown, saved) => {
    expect(textAfterOpening(source)).toBe(shown)
    const once = roundTripMarkdown(source)
    expect(once).toBe(saved)
    expect(once).not.toContain('&amp;')
    expect(roundTripMarkdown(once)).toBe(once)
  })

  it.each([
    ['&foo; stays', '&amp;foo; stays'],
    ['&amp;nbsp; is text', '&amp;nbsp; is text'],
    ['a &amp; b &lt; c', 'a & b < c'],
    ['a & b', 'a & b'],
    ['AT&T', 'AT&T'],
    ['&copycat; stays', '&amp;copycat; stays'],
    ['`&copy;` stays in code', '`&copy;` stays in code'],
    ['```\n&copy; &nbsp;\n```', '```\n&copy; &nbsp;\n```'],
    ['a\n**b**\nc', 'a\n**b**\nc'],
    ['a  \nb', 'a  \nb']
  ])('saves %j without changing its meaning', (source, saved) => {
    expect(roundTripMarkdown(source)).toBe(saved)
    expect(roundTripMarkdown(saved)).toBe(saved)
  })

  it('shows unknown, escaped and code entities as typed', () => {
    expect(textAfterOpening('&foo; &amp;nbsp; `&copy;`')).toBe('&foo; &nbsp; &copy;')
    expect(textAfterOpening('&copycat; &copy')).toBe('&copycat; &copy')
  })

  it('keeps the link on a linked no-break space', () => {
    const source = 'a\n\n[&nbsp;](https://old.test)\n\nb'
    expect(roundTripMarkdown(source)).toBe(source)
    expect(markdownAfterTextReplace(source, '\u00a0', '\u00a0\u00a0')).toBe(
      'a\n\n[&nbsp;&nbsp;](https://old.test)\n\nb'
    )
  })

  it('keeps a document that only holds spacing paragraphs, and an empty one empty', () => {
    expect(markdownAfterTextReplace('x\n\n&nbsp;&nbsp;', 'x', '').trim()).toBe('&nbsp;&nbsp;')
    expect(roundTripMarkdown('&nbsp;&nbsp;')).toBe('&nbsp;&nbsp;')
    expect(roundTripMarkdown('')).toBe('')
    const codec = createRichMarkdownEditorCodec()
    const editor = new Editor({
      element: null,
      extensions: createRichMarkdownExtensions({ codec }),
      content: { type: 'doc', content: [{ type: 'paragraph' }, { type: 'paragraph' }] }
    })
    try {
      expect(editor.getMarkdown()).toBe('')
    } finally {
      editor.destroy()
    }
  })

  it.each([
    ['a&#10;&#10;b', 'a\n\nb'],
    ['a&#10;&#10;&#10;b', 'a\n\n\nb'],
    ['a&#10;  &#10;b', 'a\n  \nb'],
    ['&#10;  &#10;b', '\n  \nb'],
    ['a&#10;  &#10;', 'a\n  \n'],
    ['&#10;&#10;b', '\n\nb'],
    ['a&#10;b', 'a\nb'],
    ['a\nb', 'a\nb'],
    ['a&#13;&#13;b', 'a\r\rb'],
    ['a&#13;b', 'a\rb'],
    ['a  \n&#10;b', 'a\nb'],
    ['a&#10;  \nb', 'a\nb'],
    ['a  \n&#10;  \nb', 'a\nb'],
    ['a  \n&#10;&#10;b', 'a\n\nb'],
    ['a&#10;', 'a\n'],
    ['&#10;a', '\na'],
    ['a&#13;', 'a\r']
  ])('keeps %j as one paragraph when saved', (source, shown) => {
    expect(textAfterOpening(source)).toBe(shown)
    const saved = roundTripMarkdown(source)
    expect(saved).not.toMatch(/\n[ \t]*\n/)
    expect(textAfterOpening(saved)).toBe(shown)
    expect(roundTripMarkdown(saved)).toBe(saved)
  })

  it.each([
    'a\r\nb\r\n\r\nc\r\n',
    '# Title\r\n\r\n- one\r\n- two\r\n\r\ntext\r\nmore\r\n',
    'a\r\nb&nbsp;c\r\n'
  ])('saves a CRLF file %j with its line endings after an edit', (source) => {
    const codec = createRichMarkdownEditorCodec()
    const editor = new Editor({
      element: null,
      extensions: createRichMarkdownExtensions({ codec }),
      content: encodeRawMarkdownHtmlForRichEditor(source, codec),
      contentType: 'markdown'
    })
    try {
      const refs = {
        originalSourceRef: { current: source },
        baseCanonicalRef: { current: editor.getMarkdown() },
        lastCommittedMarkdownRef: { current: source }
      }
      expect(editor.getMarkdown()).not.toContain('&#13;\n')
      expect(editor.state.doc.textContent).not.toContain('\r')
      expect(commitRichMarkdownSerialization(editor, refs, roundTripMarkdown).markdown).toBe(source)
      editor.view.dispatch(editor.state.tr.insertText('X', editor.state.doc.content.size - 1))
      const saved = commitRichMarkdownSerialization(editor, refs, roundTripMarkdown).markdown
      expect(saved).not.toContain('&#13;\r')
      expect(saved.replace(/X(?=\r\n$)/, '')).toBe(source)
    } finally {
      editor.destroy()
    }
  })

  it('keeps the bytes of an unedited entity paragraph when another block is edited', () => {
    const source = 'Copyright &copy; 2024\n\nother\n'
    const codec = createRichMarkdownEditorCodec()
    const editor = new Editor({
      element: null,
      extensions: createRichMarkdownExtensions({ codec }),
      content: encodeRawMarkdownHtmlForRichEditor(source, codec),
      contentType: 'markdown'
    })
    try {
      const refs = {
        originalSourceRef: { current: source },
        baseCanonicalRef: { current: editor.getMarkdown() },
        lastCommittedMarkdownRef: { current: source }
      }
      editor.view.dispatch(editor.state.tr.insertText('X', editor.state.doc.content.size - 1))
      expect(commitRichMarkdownSerialization(editor, refs, roundTripMarkdown).markdown).toBe(
        'Copyright &copy; 2024\n\notherX\n'
      )
    } finally {
      editor.destroy()
    }
  })
})
