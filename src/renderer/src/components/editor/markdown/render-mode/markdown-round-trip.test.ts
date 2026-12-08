import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
import type { Node as ProseMirrorNode } from '@tiptap/pm/model'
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

describe('rich markdown inline html beside destinations', () => {
  it('still reads inline html outside a link destination', () => {
    const codec = createRichMarkdownEditorCodec()
    const encoded = encodeRawMarkdownHtmlForRichEditor('a <span>b</span> [x](<my file.pdf>)', codec)
    expect(encoded).toContain(codec.transport.create('inline-html', '<span>'))
    expect(encoded.endsWith('[x](<my file.pdf>)')).toBe(true)
    for (const destination of [
      '[x](<my file.pdf>)',
      '![a](<my pic.png>)',
      '[x](<my file.pdf> "t")'
    ]) {
      expect(encodeRawMarkdownHtmlForRichEditor(destination, codec)).toBe(destination)
    }
    expect(roundTripMarkdown('a <span>b</span>')).toBe('a <span>b</span>')
  })
})

function reopenedNodes<T>(markdown: string, pick: (node: ProseMirrorNode) => T[]): T[] {
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: null,
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(markdown, codec),
    contentType: 'markdown'
  })
  try {
    const found: T[] = []
    editor.state.doc.descendants((node: ProseMirrorNode) => {
      found.push(...pick(node))
    })
    return found
  } finally {
    editor.destroy()
  }
}

function reopenedLinkHrefs(markdown: string): (string | null)[] {
  return reopenedNodes(markdown, (node) =>
    node.marks.filter((mark) => mark.type.name === 'link').map((mark) => mark.attrs.href)
  )
}

function reopenedImageSrcs(markdown: string): string[] {
  return reopenedNodes(markdown, (node) => (node.type.name === 'image' ? [node.attrs.src] : []))
}

describe('rich markdown link destinations', () => {
  const cases: { name: string; source: string; href: string; saved: string }[] = [
    {
      name: 'a space in the url',
      source: '[x](<https://a.b/my file.pdf>)',
      href: 'https://a.b/my file.pdf',
      saved: '[x](<https://a.b/my file.pdf>)'
    },
    {
      name: 'an unbalanced closing paren',
      source: '[x](https://a.b/x\\))',
      href: 'https://a.b/x)',
      saved: '[x](<https://a.b/x)>)'
    },
    {
      name: 'an unbalanced opening paren',
      source: '[x](<https://a.b/x(>)',
      href: 'https://a.b/x(',
      saved: '[x](<https://a.b/x(>)'
    },
    {
      name: 'an escaped angle bracket',
      source: '[x](<https://a.b/a\\>b c>)',
      href: 'https://a.b/a>b c',
      saved: '[x](<https://a.b/a\\>b c>)'
    },
    {
      name: 'a space in a relative name',
      source: '[x](<my file.pdf>)',
      href: 'my file.pdf',
      saved: '[x](<my file.pdf>)'
    },
    {
      name: 'a title with a spaced relative name',
      source: '[x](<my file.pdf> "t")',
      href: 'my file.pdf',
      saved: '[x](<my file.pdf> "t")'
    },
    {
      name: 'a trailing backslash after a space',
      source: '[x](<a b\\\\>)',
      href: 'a b\\',
      saved: '[x](<a b\\\\>)'
    },
    {
      name: 'a backslash before a space',
      source: '[x](<a\\b c>)',
      href: 'a\\b c',
      saved: '[x](<a\\b c>)'
    },
    {
      name: 'a trailing backslash alone',
      source: '[x](x\\\\)',
      href: 'x\\',
      saved: '[x](x\\\\)'
    },
    {
      name: 'a windows drive path (control)',
      source: '[x](C:\\docs\\a.md)',
      href: 'C:\\docs\\a.md',
      saved: '[x](C:\\docs\\a.md)'
    },
    {
      name: 'a windows relative path (control)',
      source: '[x](..\\img\\a.md)',
      href: '..\\img\\a.md',
      saved: '[x](..\\img\\a.md)'
    },
    {
      name: 'balanced parens (control)',
      source: '[x](https://a.b/a_(b))',
      href: 'https://a.b/a_(b)',
      saved: '[x](https://a.b/a_(b))'
    },
    {
      name: 'a plain url (control)',
      source: '[x](https://a.b/x)',
      href: 'https://a.b/x',
      saved: '[x](https://a.b/x)'
    },
    {
      name: 'a title with a spaced url',
      source: '[x](<https://a.b/my file.pdf> "t")',
      href: 'https://a.b/my file.pdf',
      saved: '[x](<https://a.b/my file.pdf> "t")'
    },
    {
      name: 'a title with a plain url (control)',
      source: '[x](https://a.b/x "t")',
      href: 'https://a.b/x',
      saved: '[x](https://a.b/x "t")'
    }
  ]

  it.each(cases)('keeps the link target across a save with $name', ({ source, href, saved }) => {
    expect(reopenedLinkHrefs(source)).toEqual([href])
    const once = roundTripMarkdown(source)
    expect(once).toBe(saved)
    expect(reopenedLinkHrefs(once)).toEqual([href])
    expect(roundTripMarkdown(once)).toBe(saved)
  })
})

describe('rich markdown image destinations', () => {
  it.each([
    [
      'a space in the path',
      '![a](<https://a.b/my pic.png>)',
      '![a](<https://a.b/my pic.png>)',
      'https://a.b/my pic.png'
    ],
    [
      'an unbalanced closing paren',
      '![a](https://a.b/x\\).png)',
      '![a](<https://a.b/x).png>)',
      'https://a.b/x).png'
    ],
    ['a space in a relative name', '![a](<my pic.png>)', '![a](<my pic.png>)', 'my pic.png'],
    ['a trailing backslash after a space', '![a](<a b\\\\>)', '![a](<a b\\\\>)', 'a b\\'],
    ['a backslash before a space', '![a](<a\\b c>)', '![a](<a\\b c>)', 'a\\b c'],
    [
      'a windows relative path (control)',
      '![a](..\\img\\a.png)',
      '![a](..\\img\\a.png)',
      '..\\img\\a.png'
    ],
    ['balanced parens (control)', '![a](x_(1).png)', '![a](x_(1).png)', 'x_(1).png'],
    ['a plain path (control)', '![a](pic.png "t")', '![a](pic.png "t")', 'pic.png']
  ])('keeps the image source across a save with %s', (_name, source, saved, src) => {
    expect(reopenedImageSrcs(source)).toEqual([src])
    const once = roundTripMarkdown(source)
    expect(once).toBe(saved)
    expect(reopenedImageSrcs(once)).toEqual([src])
    expect(roundTripMarkdown(once)).toBe(saved)
  })
})
