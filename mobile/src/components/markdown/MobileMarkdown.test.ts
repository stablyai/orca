import { createElement } from 'react'
import { act, create, type ReactTestRenderer } from 'react-test-renderer'
import { describe, expect, it } from 'vitest'
import type { FileLinkExists } from '#shared/native-chat/file-access/native-chat-file-link-tree'
import {
  LEADING_COMMANDS_ONLY,
  type NativeChatInvocations
} from '#shared/native-chat/input/commands/native-chat-invocation-tokens'
import { parseGrowingMobileMarkdownTree } from './parsing/mobile-markdown-growing-tree'
import { parseMobileMarkdownTree } from './parsing/mobile-markdown-tree'
import { normalizeMobileMarkdownPreviewHtml } from './parsing/mobile-markdown-preview-html'
import { useMobileMarkdownTree } from './parsing/use-mobile-markdown-tree'

it('recognizes a closing fence after an earlier lone CR', () => {
  const tree = parseMobileMarkdownTree(
    'First\rSecond\n\n```mermaid\nflowchart LR\n  A --> B\n```',
    false
  )

  expect(tree.children[1]).toMatchObject({
    type: 'code',
    lang: 'mermaid',
    value: 'flowchart LR\n  A --> B',
    closed: true
  })
})

describe('normalizeMobileMarkdownPreviewHtml', () => {
  it('preserves angle brackets and generics inside fenced and inline code', () => {
    expect(normalizeMobileMarkdownPreviewHtml('```html\n<div>x</div>\n```')).toBe(
      '```html\n<div>x</div>\n```'
    )
    expect(normalizeMobileMarkdownPreviewHtml('```ts\nconst x: Array<string> = []')).toBe(
      '```ts\nconst x: Array<string> = []'
    )
    expect(normalizeMobileMarkdownPreviewHtml('Use `Array<string>` here')).toBe(
      'Use `Array<string>` here'
    )
  })

  it('strips nested HTML and SVG markup without leaking tag variants', () => {
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<p>Logo<svg viewBox="0 0 1 1"><g><path d="M0 > 0"/></g></svg> done</p>'
      )
    ).toBe('Logo done')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<svg/onload=alert(1)><path/></svg> done')).toBe(
      'Logo done'
    )
    expect(normalizeMobileMarkdownPreviewHtml('Logo<svg=invalid><path/></svg> done')).toBe(
      'Logo done'
    )
    expect(normalizeMobileMarkdownPreviewHtml('Logo<svg=invalid>Hi')).toBe('LogoHi')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<my-widget=invalid>Hi')).toBe('LogoHi')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<my-widget disabled>Hi')).toBe('LogoHi')
    expect(normalizeMobileMarkdownPreviewHtml('<SVG><PATH/></SVG>')).toBe('')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<svg>Hi<path>there')).toBe('LogoHithere')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<center>Hi <font>there <marquee>now')).toBe(
      'LogoHi there now'
    )
    expect(normalizeMobileMarkdownPreviewHtml('<my-widget>Hi</my-widget>')).toBe('Hi')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<foo>Hi</foo> done')).toBe('LogoHi done')
    expect(normalizeMobileMarkdownPreviewHtml('</1>Logo<svg>Hi</svg> done')).toBe('</1>LogoHi done')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<svg>Hi</svg   > done')).toBe('LogoHi done')
    expect(normalizeMobileMarkdownPreviewHtml('&lt;svg&gt;&lt;path/&gt;&lt;/svg&gt;')).toBe(
      '<svg><path/></svg>'
    )
    expect(normalizeMobileMarkdownPreviewHtml('<p>Use &lt;svg&gt; icons</p>')).toBe(
      'Use <svg> icons'
    )
    expect(normalizeMobileMarkdownPreviewHtml('<p title="a > b">x</p>')).toBe('x')
    expect(normalizeMobileMarkdownPreviewHtml("<p title='a > b'>x</p>")).toBe('x')
    expect(normalizeMobileMarkdownPreviewHtml('<img alt="a > b">')).toBe('a > b')
    expect(
      normalizeMobileMarkdownPreviewHtml('<a title="a > b" href="https://example.com">link</a>')
    ).toBe('[link](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a href="https://example.com">first <a href="https://example.com">second'
      )
    ).toBe('first second')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a-widget href="https://wrong.example">custom</a-widget> <a href="https://example.com">real</a>'
      )
    ).toBe('custom [real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a data-href="https://wrong.example" href="https://example.com">real</a>'
      )
    ).toBe('[real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a title="see href=https://wrong.example" href="https://example.com">real</a>'
      )
    ).toBe('[real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml('<a data-href="https://wrong.example">plain</a>')
    ).toBe('plain')
    expect(normalizeMobileMarkdownPreviewHtml('<img data-alt="wrong" alt="right">')).toBe('right')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a:widget href="https://wrong.example">custom</a:widget> <a href="https://example.com">real</a>'
      )
    ).toBe('custom [real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a=invalid href="https://wrong.example">bad <a href="https://example.com">real</a>'
      )
    ).toBe('bad [real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a href="https://wrong.example"/>bad <a href="https://example.com">real</a>'
      )
    ).toBe('bad [real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<a href="https://wrong.example">bad <a href="https://example.com">real</a>'
      )
    ).toBe('bad [real](https://example.com)')
    expect(
      normalizeMobileMarkdownPreviewHtml(
        'before<p title="unterminated>middle<svg><path/></svg>after'
      )
    ).toBe('beforemiddleafter')
    expect(normalizeMobileMarkdownPreviewHtml('before<p title=x<svg><path/></svg>after')).toBe(
      'beforeafter'
    )
    expect(normalizeMobileMarkdownPreviewHtml('<p>first</p><p>second')).toBe('first\nsecond')
    expect(normalizeMobileMarkdownPreviewHtml('<strong>first</strong><strong>second')).toBe(
      '**first**second'
    )
    expect(
      normalizeMobileMarkdownPreviewHtml(
        '<strong-widget>custom</strong-widget> <strong>real</strong>'
      )
    ).toBe('custom **real**')
    expect(
      normalizeMobileMarkdownPreviewHtml('Logo<strong=invalid>Hi <strong>real</strong> done')
    ).toBe('LogoHi **real** done')
    expect(normalizeMobileMarkdownPreviewHtml('Logo<strong />Hi <strong>real</strong> done')).toBe(
      'LogoHi **real** done'
    )
    expect(normalizeMobileMarkdownPreviewHtml('<strong>bad <strong>real</strong> done')).toBe(
      'bad **real** done'
    )
    expect(normalizeMobileMarkdownPreviewHtml(`${'<p>x'.repeat(4096)}</p>`)).toBe(
      `${'x'.repeat(4095)}\nx`
    )
  })

  // İ lowercases to two code units; tag offsets must still index the source text.
  it.each(['I', 'İ'])('keeps tags after %s in place', (letter) => {
    expect(normalizeMobileMarkdownPreviewHtml(`<p>${letter}stanbul</p>next`)).toBe(
      `${letter}stanbul\nnext`
    )
    expect(
      normalizeMobileMarkdownPreviewHtml(`${letter} <a href="https://x.dev">guide</a> now`)
    ).toBe(`${letter} [guide](https://x.dev) now`)
    expect(normalizeMobileMarkdownPreviewHtml(`${letter} <b>bold</b> end`)).toBe(
      `${letter} **bold** end`
    )
  })
})

it('parses indented README anchors after a break without turning code examples into links', () => {
  const source = [
    '# Project',
    '',
    '<div align="center">',
    '  <p>',
    '    Description<br />',
    '    <a href="https://example.org/docs">Docs</a>',
    '    <a href="https://example.org/api">API</a> for &lt;div&gt; <code>&lt;T&gt;</code>',
    '    pnpm install',
    '~~~html',
    '    <a href="/inside">one &lt;K&gt;',
    '    two</a>',
    '~~~',
    '  </p>',
    '    ```html',
    '    <a href="/sample">Sample</a>',
    '    ```',
    '<pre><code>#include &lt;stdio.h&gt;',
    'int main() {}</code></pre>',
    '</div>'
  ].join('\n')

  const guide = parseMobileMarkdownTree(source, false, false, undefined, true)
  const link = () => {}
  const start = source.slice(0, source.indexOf('API'))
  const { cache } = parseGrowingMobileMarkdownTree(null, start, true, true, link)
  const { root } = parseGrowingMobileMarkdownTree(cache, source, true, true, link)
  for (const tree of [guide, root]) {
    expect(tree.children).toMatchObject([
      { type: 'heading' },
      { type: 'paragraph' },
      {
        type: 'paragraph',
        children: [
          { type: 'link', url: 'https://example.org/docs' },
          { type: 'text' },
          { type: 'link', url: 'https://example.org/api' },
          { type: 'text', value: ' for <div> ' },
          { type: 'inlineCode', value: '<T>' }
        ]
      },
      { type: 'code', value: 'pnpm install' },
      { type: 'code', value: '    [one <K>\n    two](/inside)' },
      { type: 'code', value: '```html\n[Sample](/sample)\n```' },
      {
        type: 'paragraph',
        children: [{ type: 'inlineCode', value: '#include <stdio.h> int main() {}' }]
      }
    ])
  }
})

it('reads an indented HTML table as text and links, not code, and keeps its dash and hash', () => {
  const source = [
    '<table>',
    '  <tr>',
    '    <td>Plan</td>',
    '    <td>Price</td>',
    '  </tr>',
    '  <tr>',
    '    <td>',
    '      Get <strong>Pro</strong> at <a href="https://example.org/pro">our site</a>',
    '    </td>',
    '    <td>-</td>',
    '    <td>',
    '      # 5',
    '      in stock',
    '    </td>',
    '  </tr>',
    '</table>'
  ].join('\n')
  expect(parseMobileMarkdownTree(source, false).children).toMatchObject([
    { type: 'paragraph', children: [{ type: 'text', value: 'Plan\nPrice' }] },
    {
      type: 'paragraph',
      children: [
        { type: 'text', value: 'Get ' },
        { type: 'strong' },
        { type: 'text', value: ' at ' },
        { type: 'link', url: 'https://example.org/pro' }
      ]
    },
    { type: 'paragraph', children: [{ type: 'text', value: '-' }] },
    { type: 'paragraph', children: [{ type: 'text', value: '# 5\nin stock' }] }
  ])
})

it.each([
  // Compact cells <td>12</td><td>3</td> were joined into the number 123.
  [['Passed', 'Failed'], ['12', '3'], 'Passed Failed\n12 3'],
  // Once apart, a cell that is only a Markdown mark must not open a heading or a list.
  [['#', 'Name'], ['1', 'Foo'], '#\u00A0Name\n1 Foo'],
  [['&nbsp;&nbsp;&nbsp;', '#', 'Name'], ['1', 'a', 'Foo'], '#\u00A0Name\n1 a Foo'],
  [['A', 'B'], ['-', '3'], 'A B\n\u200A-\u00A03']
])('keeps adjacent HTML table cells %j and %j apart as text', (head, row, value) => {
  const source = `<table><tr><th>${head.join('</th><th>')}</th></tr><tr><td>${row.join('</td><td>')}</td></tr></table>`
  expect(parseMobileMarkdownTree(source, false).children).toMatchObject([
    { type: 'paragraph', children: [{ type: 'text', value }] }
  ])
})

it('leaves an indented table in a fenced HTML example as written', () => {
  const table =
    '<table>\n  <tr>\n    <td>A</td>\n  </tr>\n  <tr>\n    <td>-</td>\n  </tr>\n</table>'
  const source = `<div>\n\`\`\`html\n${table}\n\`\`\`\n</div>`
  expect(parseMobileMarkdownTree(source, false).children).toMatchObject([
    { type: 'code', value: table }
  ])
})

it('keeps an escaped tag in an indented HTML table visible', () => {
  const source =
    '<table>\n  <tr>\n    <td>A</td>\n  </tr>\n  <tr>\n    <td>&lt;Button&gt;</td>\n  </tr>\n</table>'
  expect(JSON.stringify(parseMobileMarkdownTree(source, false))).toContain('<Button>')
})

it('links confirmed CJK file paths before highlighting skill and command invocations', () => {
  const views: ReactTestRenderer[] = []
  const renderTree = (initial: {
    text: string
    invocations: NativeChatInvocations
    fileLinkExists: FileLinkExists
  }) => {
    let result!: ReturnType<typeof useMobileMarkdownTree>
    function Harness(props: typeof initial) {
      result = useMobileMarkdownTree(props.text, false, false, true, {
        fileLinkExists: props.fileLinkExists,
        githubRepo: undefined,
        invocations: props.invocations
      })
      return null
    }
    let view!: ReactTestRenderer
    act(() => {
      view = create(createElement(Harness, initial))
    })
    views.push(view)
    return {
      root: () => result.root,
      update: (next: typeof initial) => {
        act(() => {
          view.update(createElement(Harness, next))
        })
      }
    }
  }

  const withSkill: NativeChatInvocations = {
    skillPrefix: '/',
    skillTokens: new Set(['/submit-pr'])
  }
  const existing = new Set([
    'src/中文/submit-pr指南.md',
    './文档/submit-pr示例.tsx',
    './文档/submit-pr',
    '/name.ext'
  ])
  const exists: FileLinkExists = (link) => existing.has(link.pathText)

  try {
    // Async host check: first render sees pending false, then re-render confirms the file exists.
    const asyncHarness = renderTree({
      text: '请用/submit-pr提交 src/中文/submit-pr指南.md',
      invocations: withSkill,
      fileLinkExists: () => false
    })
    asyncHarness.update({
      text: '请用/submit-pr提交 src/中文/submit-pr指南.md',
      invocations: withSkill,
      fileLinkExists: exists
    })
    expect(asyncHarness.root().children).toMatchObject([
      {
        type: 'paragraph',
        children: [
          { type: 'text', value: '请用' },
          { type: 'mention', value: '/submit-pr', invocation: true },
          { type: 'text', value: '提交 ' },
          {
            type: 'link',
            url: '#orca-native-chat-file=src%2F%E4%B8%AD%E6%96%87%2Fsubmit-pr%E6%8C%87%E5%8D%97.md',
            children: [{ type: 'text', value: 'src/中文/submit-pr指南.md' }]
          }
        ]
      }
    ])

    const relativeHarness = renderTree({
      text: './文档/submit-pr示例.tsx 和 ./文档/submit-pr',
      invocations: withSkill,
      fileLinkExists: exists
    })
    expect(relativeHarness.root().children).toMatchObject([
      {
        type: 'paragraph',
        children: [
          {
            type: 'link',
            url: '#orca-native-chat-file=.%2F%E6%96%87%E6%A1%A3%2Fsubmit-pr%E7%A4%BA%E4%BE%8B.tsx',
            children: [{ type: 'text', value: './文档/submit-pr示例.tsx' }]
          },
          { type: 'text', value: ' 和 ' },
          {
            type: 'link',
            url: '#orca-native-chat-file=.%2F%E6%96%87%E6%A1%A3%2Fsubmit-pr',
            children: [{ type: 'text', value: './文档/submit-pr' }]
          }
        ]
      }
    ])

    const leadingPathHarness = renderTree({
      text: '/name.ext。',
      invocations: LEADING_COMMANDS_ONLY,
      fileLinkExists: exists
    })
    const leadingParagraph = leadingPathHarness.root().children[0]
    expect(leadingParagraph?.type).toBe('paragraph')
    expect(
      leadingParagraph && 'children' in leadingParagraph
        ? leadingParagraph.children.filter((node) => node.type !== 'text' || node.value !== '')
        : []
    ).toMatchObject([
      {
        type: 'link',
        url: '#orca-native-chat-file=%2Fname.ext',
        children: [{ type: 'text', value: '/name.ext' }]
      },
      { type: 'text', value: '。' }
    ])

    const leadingCommandHarness = renderTree({
      text: '/compact keep src/中文/submit-pr指南.md',
      invocations: LEADING_COMMANDS_ONLY,
      fileLinkExists: exists
    })
    expect(leadingCommandHarness.root().children).toMatchObject([
      {
        type: 'paragraph',
        children: [
          { type: 'mention', value: '/compact', invocation: true },
          { type: 'text', value: ' keep ' },
          {
            type: 'link',
            url: '#orca-native-chat-file=src%2F%E4%B8%AD%E6%96%87%2Fsubmit-pr%E6%8C%87%E5%8D%97.md',
            children: [{ type: 'text', value: 'src/中文/submit-pr指南.md' }]
          }
        ]
      }
    ])
  } finally {
    act(() => {
      for (const view of views) {
        view.unmount()
      }
    })
  }
})
