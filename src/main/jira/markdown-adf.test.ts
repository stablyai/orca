import { toText } from 'hast-util-to-text'
import remarkParse from 'remark-parse'
import remarkRehype from 'remark-rehype'
import { unified } from 'unified'
import { visitParents } from 'unist-util-visit-parents'
import { expect, it } from 'vitest'
import { commentMarkdownRehypePlugins } from '#shared/markdown/chat-markdown-pipeline'
import { commentMarkdownRemarkPlugins } from '#shared/markdown/comment-markdown-remark-plugins'
import { markdownToAdf } from './markdown-adf'
import { adfToMarkdownText } from './adf-markdown'

it('round-trips supported block structure and mixed inline marks', async () => {
  const source =
    '# Heading\n\n**one [two](https://example.com) three**\n\n*em* ~~strike~~ `code` [Ada](mailto:ada@example.com)\n\n3. item\n   - nested\n\n> quote\n\n---'
  expect(adfToMarkdownText(await markdownToAdf(source))).toBe(
    '# Heading\n\n**one [two](https://example.com) three**\n\n_em_ ~~strike~~ `code` [Ada](mailto:ada@example.com)\n\n3. item\n   - nested\n\n> quote\n\n---'
  )
})

it('converts CRLF and CR to a break in prose and a space in inline code', async () => {
  const doc = await markdownToAdf('first\r\nsecond\r`one\r\ntwo\rthree`')
  expect(doc.content).toEqual([
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'first' },
        { type: 'hardBreak' },
        { type: 'text', text: 'second' },
        { type: 'hardBreak' },
        { type: 'text', text: 'one two three', marks: [{ type: 'code' }] }
      ]
    }
  ])
})

it('parses the Markdown after a bare url that ends at a prose mark', async () => {
  const doc = await markdownToAdf('https://example.com/a.，**b c**后')
  expect(doc.content).toEqual([
    {
      type: 'paragraph',
      content: [
        {
          type: 'text',
          text: 'https://example.com/a',
          marks: [{ type: 'link', attrs: { href: 'https://example.com/a' } }]
        },
        { type: 'text', text: '.，' },
        { type: 'text', text: 'b c', marks: [{ type: 'strong' }] },
        { type: 'text', text: '后' }
      ]
    }
  ])
})

it('links every www. address in a list separated by prose marks', async () => {
  const doc = await markdownToAdf('www.a.com/文档、www.b.com/文档、www.c.com/文档')
  const link = (address: string) => ({
    type: 'text',
    text: address,
    marks: [{ type: 'link', attrs: { href: `http://${address}` } }]
  })
  expect(doc.content).toEqual([
    {
      type: 'paragraph',
      content: [
        link('www.a.com/文档'),
        { type: 'text', text: '、' },
        link('www.b.com/文档'),
        { type: 'text', text: '、' },
        link('www.c.com/文档')
      ]
    }
  ])
})

it('preserves GFM table cells, literal pipes and inline code on read-back', async () => {
  const source = '| Name | Value |\n| --- | --- |\n| **bold** | `a\\|b` |\n| empty | |'
  expect(adfToMarkdownText(await markdownToAdf(source))).toBe(
    '| Name | Value |\n| - | - |\n| **bold** | `a\\|b` |\n| empty | |'
  )
})

it('round-trips Jira table code with escaped pipes without splitting cells or linking URLs', async () => {
  const code = (text: string) => ({
    type: 'paragraph',
    content: [{ type: 'text', text, marks: [{ type: 'code' }] }]
  })
  const row = (type: string, values: string[]) => ({
    type: 'tableRow',
    content: values.map((text) => ({ type, content: [code(text)] }))
  })
  const doc = {
    type: 'doc',
    content: [
      {
        type: 'table',
        content: [
          row('tableHeader', ['foo\\|bar', 'foo|bar']),
          row('tableCell', ['foo\\\\|bar', 'a\\|<>&amp; **bold** `x` [y](z)']),
          row('tableCell', ['curl https://example.com | grep "a\\|b"', 'a\\|me@example.com'])
        ]
      },
      code('foo\\|bar')
    ]
  }
  const markdown = adfToMarkdownText(doc)
  const processor = unified()
    .use(remarkParse)
    .use(commentMarkdownRemarkPlugins)
    .use(remarkRehype, { allowDangerousHtml: true })
    .use(commentMarkdownRehypePlugins)
  const tree = processor.runSync(processor.parse(markdown), markdown)
  const rendered: string[][] = []
  visitParents(tree, 'element', (node) => {
    if (['th', 'td', 'p'].includes(node.tagName)) {
      expect(node.children).toMatchObject([{ tagName: 'code', children: [{ type: 'text' }] }])
      rendered.push([node.tagName, toText(node)])
    }
  })
  expect(rendered).toEqual([
    ['th', 'foo\\|bar'],
    ['th', 'foo|bar'],
    ['td', 'foo\\\\|bar'],
    ['td', 'a\\|<>&amp; **bold** `x` [y](z)'],
    ['td', 'curl https://example.com | grep "a\\|b"'],
    ['td', 'a\\|me@example.com'],
    ['p', 'foo\\|bar']
  ])
  expect(await markdownToAdf(markdown)).toMatchObject(doc)
})

it('keeps quoted unsupported structures as source rather than dropping content', async () => {
  expect(await markdownToAdf('> ---')).toEqual({
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'blockquote',
        content: [{ type: 'paragraph', content: [{ type: 'text', text: '---' }] }]
      }
    ]
  })
  expect(await markdownToAdf('> | a | b |\r> | - | - |\r\n> | c | d |')).toEqual({
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'blockquote',
        content: [
          {
            type: 'paragraph',
            content: [
              { type: 'text', text: '| a | b |' },
              { type: 'hardBreak' },
              { type: 'text', text: '| - | - |' },
              { type: 'hardBreak' },
              { type: 'text', text: '| c | d |' }
            ]
          }
        ]
      }
    ]
  })
})

it('keeps code whitespace, language and embedded fences including in lists', async () => {
  const doc = {
    type: 'doc',
    content: [
      {
        type: 'bulletList',
        content: [
          {
            type: 'listItem',
            content: [
              { type: 'paragraph', content: [{ type: 'text', text: 'example' }] },
              {
                type: 'codeBlock',
                attrs: { language: 'js' },
                content: [{ type: 'text', text: 'a  \n\n\nb\n```\n' }]
              }
            ]
          }
        ]
      }
    ]
  }
  expect(adfToMarkdownText(doc)).toBe('- example\n  ````js\n  a  \n\n\n  b\n  ```\n\n  ````')
})

it('keeps a paragraph starting with spaces and a tab out of indented code', async () => {
  const doc = {
    type: 'doc',
    version: 1,
    content: [{ type: 'paragraph', content: [{ type: 'text', text: '  \tReport' }] }]
  }
  expect(await markdownToAdf(adfToMarkdownText(doc))).toEqual(doc)
})

it('escapes active literal syntax while keeping identifiers and bare links readable', () => {
  const doc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'snake_case & plain https://example.com/a_b?x=1&y=2 me@example.com **x** [x]'
          }
        ]
      }
    ]
  }
  expect(adfToMarkdownText(doc)).toBe(
    'snake_case & plain https://example.com/a_b?x=1&y=2 me@example.com \\*\\*x\\*\\* \\[x]'
  )
})

it('keeps literal entity spellings and code bytes in direct read-back', async () => {
  const doc = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: '&#x3067; &#X41;' }] },
      {
        type: 'paragraph',
        content: [{ type: 'text', text: '&#x3067; &#X41;', marks: [{ type: 'code' }] }]
      },
      { type: 'codeBlock', content: [{ type: 'text', text: '&#x3067; &#X41;' }] },
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'link',
            marks: [{ type: 'link', attrs: { href: 'https://example.com/?q=&#x3067;&r=&#X41;' } }]
          }
        ]
      }
    ]
  }
  expect(adfToMarkdownText(await markdownToAdf('\\&#X41;'))).toBe('\\&#X41;')
  const markdown = adfToMarkdownText(doc)
  expect(markdown).toContain(
    '\\&#x3067; \\&#X41;\n\n`&#x3067; &#X41;`\n\n```\n&#x3067; &#X41;\n```'
  )
  expect(
    adfToMarkdownText({
      type: 'doc',
      content: [
        {
          type: 'paragraph',
          content: [
            {
              type: 'text',
              text: 'query',
              marks: [{ type: 'link', attrs: { href: 'https://example.com/files?diff=split&w=1' } }]
            }
          ]
        }
      ]
    })
  ).toBe('[query](https://example.com/files?diff=split&w=1)')
  expect(await markdownToAdf(markdown)).toMatchObject({
    content: expect.arrayContaining([
      {
        type: 'paragraph',
        content: [
          {
            type: 'text',
            text: 'link',
            marks: [{ type: 'link', attrs: { href: 'https://example.com/?q=&#x3067;&r=&#X41;' } }]
          }
        ]
      }
    ])
  })
  expect(
    adfToMarkdownText(
      {
        type: 'doc',
        content: [
          { type: 'mediaSingle', content: [{ type: 'media', attrs: { id: 'entity-media' } }] }
        ]
      },
      { resolveMedia: () => '![img](https://example.com/?q=&#x3067;&r=&#X41;)' }
    )
  ).toBe('![img](https://example.com/?q=&#x3067;&r=&#X41;)')
})

it('keeps every definition that no link shows as text where it was typed', async () => {
  const source =
    '[~jdoe]: thanks\n\nSee [log][1] and [QA]\n\n[QA]: passed\n[1]: https://x.y/log\n[1]: https://x.y/other\n\nEnd'
  const document = await markdownToAdf(source)
  expect(document.content).toEqual([
    { type: 'paragraph', content: [{ type: 'text', text: '[~jdoe]: thanks' }] },
    {
      type: 'paragraph',
      content: [
        { type: 'text', text: 'See ' },
        {
          type: 'text',
          text: 'log',
          marks: [{ type: 'link', attrs: { href: 'https://x.y/log' } }]
        },
        { type: 'text', text: ' and ' },
        { type: 'text', text: '[QA]' }
      ]
    },
    { type: 'paragraph', content: [{ type: 'text', text: '[QA]: passed' }] },
    { type: 'paragraph', content: [{ type: 'text', text: '[1]: https://x.y/other' }] },
    { type: 'paragraph', content: [{ type: 'text', text: 'End' }] }
  ])
})

it('preserves adjacent ordered lists and their starting numbers on read-back', async () => {
  const doc = await markdownToAdf('1. Alpha\n2. Beta\n\n7) Gamma\n8) Delta\n\n1. Restart')
  expect(await markdownToAdf(adfToMarkdownText(doc))).toEqual(doc)
})

it('keeps adjacent bullet lists separate on read-back', async () => {
  const doc = await markdownToAdf('- Alpha\n- Beta\n\n+ Gamma\n\n- Delta')
  expect(await markdownToAdf(adfToMarkdownText(doc))).toEqual(doc)
})
