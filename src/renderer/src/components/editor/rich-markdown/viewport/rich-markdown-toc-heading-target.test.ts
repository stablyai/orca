// @vitest-environment happy-dom

import { expect, it } from 'vitest'
import { Editor } from '@tiptap/core'

import { buildMarkdownTableOfContents } from '../../markdown/navigation/markdown-table-of-contents'
import { createRichMarkdownHtmlSuperscriptLinkContext } from '../citations/rich-markdown-html-superscript-link-context'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { findRichMarkdownTocHeadingTarget } from './rich-markdown-toc-heading-target'

it('finds headings with inline HTML or tag-like text in the editor by their preview ids', () => {
  const markdown = [
    '## Press <kbd>Ctrl</kbd>+<kbd>K</kbd>',
    '## A<span title="x > y">B</span>',
    '## A<span title="x < y">C</span>',
    '## One <br> two',
    '## impl<T: Display> for Foo',
    '## Use <React.Fragment> here',
    '## <img src="logo.png">',
    '## Note <sup><a href="https://example.com">1</a></sup>',
    '## Note 1'
  ].join('\n\n')
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: document.createElement('div'),
    // Same options as the app's editor, which renders superscript links as their label.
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

  try {
    const headings = Array.from(editor.view.dom.querySelectorAll<HTMLElement>('h2'))
    const items = buildMarkdownTableOfContents(markdown)
    const found = items.map((item) => {
      const heading = findRichMarkdownTocHeadingTarget(editor.view.dom, items, item.id)
      return { id: item.id, title: item.title, heading: heading ? headings.indexOf(heading) : -1 }
    })

    expect(found).toEqual([
      { id: 'press-ctrlk', title: 'Press Ctrl+K', heading: 0 },
      { id: 'ab', title: 'AB', heading: 1 },
      { id: 'ac', title: 'AC', heading: 2 },
      { id: 'one--two', title: 'One two', heading: 3 },
      { id: 'implt-display-for-foo', title: 'impl<T: Display> for Foo', heading: 4 },
      { id: 'use-reactfragment-here', title: 'Use <React.Fragment> here', heading: 5 },
      { id: '', title: '<img src="logo.png">', heading: 6 },
      { id: 'note-1', title: 'Note 1', heading: 7 },
      { id: 'note-1-1', title: 'Note 1', heading: 8 }
    ])
  } finally {
    editor.destroy()
  }
})
