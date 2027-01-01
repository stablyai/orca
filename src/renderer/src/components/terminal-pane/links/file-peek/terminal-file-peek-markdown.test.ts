import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import { expect, it } from 'vitest'
import CommentMarkdown from '@/components/comment-markdown/CommentMarkdown'
import { TERMINAL_FILE_PEEK_MARKDOWN_EXTENSION } from './terminal-file-peek-markdown'

it('lets untrusted Markdown neither load, navigate nor take focus', () => {
  const html = renderToStaticMarkup(
    createElement(CommentMarkdown, {
      content: [
        '[link](https://example.com/a) ![remote](https://example.com/b.png)',
        '![inline](data:image/png;base64,AAAA)',
        '<picture><source srcset="https://example.com/c.png"><img src="file:///c.png" alt="raw"></picture>',
        '<details open><summary tabindex="0" accesskey="x">More</summary>body</details>'
      ].join('\n\n'),
      extension: TERMINAL_FILE_PEEK_MARKDOWN_EXTENSION
    })
  )
  expect(html).toContain('link')
  expect(html).toContain('remote')
  expect(html).toContain('raw')
  expect(html).toContain('More')
  expect(html).not.toMatch(/<(?:a|img|source|picture|details|summary)[\s>]/)
  expect(html).not.toMatch(/\s(?:href|src|srcset|tabindex|accesskey)=/i)
})
