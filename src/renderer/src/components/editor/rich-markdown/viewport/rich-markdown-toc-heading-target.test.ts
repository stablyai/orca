// @vitest-environment happy-dom

import { expect, it } from 'vitest'
import { Editor } from '@tiptap/core'

import { buildMarkdownTableOfContents } from '../../markdown/navigation/markdown-table-of-contents'
import { createRichMarkdownEditorCodec } from '../document/rich-markdown-source-transport'
import { encodeRawMarkdownHtmlForRichEditor } from '../raw-source/raw-markdown-html'
import { createRichMarkdownExtensions } from '../schema/rich-markdown-extensions'
import { findRichMarkdownTocHeadingTarget } from './rich-markdown-toc-heading-target'

it('finds headings with inline HTML or tag-like text in the editor by their preview ids', () => {
  const markdown = [
    '## Press <kbd>Ctrl</kbd>+<kbd>K</kbd>',
    '## A<span title="x > y">B</span>',
    '## impl<T: Display> for Foo',
    '## Use <React.Fragment> here',
    '## <img src="logo.png">'
  ].join('\n\n')
  const codec = createRichMarkdownEditorCodec()
  const editor = new Editor({
    element: document.createElement('div'),
    extensions: createRichMarkdownExtensions({ codec }),
    content: encodeRawMarkdownHtmlForRichEditor(markdown, codec),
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
      { id: 'implt-display-for-foo', title: 'impl<T: Display> for Foo', heading: 2 },
      { id: 'use-reactfragment-here', title: 'Use <React.Fragment> here', heading: 3 },
      { id: '', title: '<img src="logo.png">', heading: 4 }
    ])
  } finally {
    editor.destroy()
  }
})
