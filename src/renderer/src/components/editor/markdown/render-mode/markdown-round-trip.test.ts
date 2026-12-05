import { describe, expect, it } from 'vitest'
import { Editor } from '@tiptap/core'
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
  it('uses the first definition of each normalized reference label', () => {
    const source = [
      '[guide] and [setup][Setup Guide]',
      '',
      '[Only][]',
      '',
      '[guide]:./first.md',
      '[GUIDE]:./second.md',
      '[ setup  guide ]:./setup.md "First title"',
      '[SETUP GUIDE]:./other.md "Second title"',
      '[only]:./only.md',
      ''
    ].join('\n')

    expect(roundTripMarkdown(source)).toBe(
      ['[guide](./first.md) and [setup](./setup.md "First title")', '', '[Only](./only.md)'].join(
        '\n'
      )
    )
  })

  it('preserves a malformed definition line and uses the next valid destination', () => {
    const source = '[guide]\n\n[guide]:./broken(\n\n[GUIDE]:./first.md\n'

    expect(roundTripMarkdown(source)).toBe('[guide](./first.md)\n\n[guide](./first.md):./broken(')
  })

  it('preserves raw HTML after an escaped label and retains real angle destinations', () => {
    const source = ['\\[x](<span>)', '[x](<./a b.md>)', '[code `]`](<span>)'].join('\n\n')
    const saved = roundTripMarkdown(source)
    expect(saved).toBe(['\\[x\\](<span>)', '[x](<./a b.md>)', '[code `]`](span)'].join('\n\n'))
    expect(roundTripMarkdown(saved)).toBe(saved)
  })

  it('preserves paragraph HTML that shares a reference destination', () => {
    const source = 'prose\n[not-a-definition]: <span>\n\n[real]: <span>'
    const saved = roundTripMarkdown(source)
    expect(saved).toBe('prose\n\\[not-a-definition\\]: <span>')
    expect(roundTripMarkdown(saved)).toBe(saved)
  })

  it('round-trips an angle destination with HTML in the link label', () => {
    const source = '[<span>x</span>](<a b>)'
    const saved = roundTripMarkdown(source)
    expect(saved).toBe(source)
    expect(roundTripMarkdown(saved)).toBe(source)
  })

  it.each([
    [
      'prose\n[guide]:./wrong.md\n\n[guide]:./first.md',
      './first.md)\n\nprose\n[guide](./first.md):./wrong.md'
    ],
    [
      '<!-- note\n[guide]:./wrong.md\n-->\n\n[guide]:./first.md',
      './first.md)\n\n<!-- note\n[guide]:./wrong.md\n-->'
    ],
    ['[guide]:./first.md\n  "A title"', './first.md "A title")']
  ])('resolves definitions with their block context in %s', (source, expected) => {
    expect(roundTripMarkdown(`[guide]\n\n${source}\n`)).toBe(`[guide](${expected}`)
  })

  it.each(['./with space.md', 'with space.md'])(
    'round-trips a spaced destination %s with a nested definition',
    (destination) => {
      const source = `[a]\n\n> [b]: ./q.md\n>\n> Quoted text\n\n[a]: <${destination}>`
      const saved = roundTripMarkdown(source)
      expect(saved).toBe(`[a](<${destination}>)\n\n> Quoted text`)
      expect(roundTripMarkdown(saved)).toBe(saved)
    }
  )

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
})
