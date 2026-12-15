// @vitest-environment happy-dom
import MarkdownIt from 'markdown-it'
import { expect, it } from 'vitest'
import { openEditorSurface as load } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

// CommonMark 0.31 / GFM spec examples for blocks the note reader parses itself, then inputs from note bug reports.
const CORPUS: readonly string[] = [
  // Fenced code blocks
  '```\n<\n >\n```',
  '~~~\n<\n >\n~~~',
  '```\naaa\n~~~\n```',
  '~~~\naaa\n```\n~~~',
  '````\naaa\n```\n``````',
  '~~~~\naaa\n~~~\n~~~~',
  '> ```\n> aaa\n\nbbb',
  '```\n\n  \n```',
  '```\n```',
  '```',
  '`````\n\n```\naaa',
  ' ```\n aaa\naaa\n```',
  '  ```\naaa\n  aaa\naaa\n  ```',
  '```ruby\ndef foo(x)\n  return 3\nend\n```',
  'foo\n```\nbar\n```\nbaz',
  // Tables
  '| foo | bar |\n| --- | --- |\n| baz | bim |',
  '| f\\|oo  |\n| ------ |\n| b `\\|` az |\n| b **\\|** im |',
  '| abc | def |\n| --- | --- |\n| bar | baz |\n> bar',
  '| abc | def |\n| --- | --- |\n| bar | baz |\nbar\n\nbar',
  '| abc | def |\n| --- | --- |\n| bar |\n| bar | baz | boo |',
  '| abc | def |\n| --- | --- |',
  // Links and images
  '[link](/uri "title")',
  '[link](/uri)',
  '[link](<>)',
  '[link](/my uri)',
  '[a](<b)c>)',
  '[link](\\(foo\\))',
  '[link](foo(and(bar)))',
  '[link](foo\\(and\\(bar\\))',
  '[link](<foo(and(bar)>)',
  '[link](foo\\)\\:)',
  '[link](#fragment)\n\n[link](http://example.com#fragment)',
  '[link](/url "title")\n[link](/url \'title\')\n[link](/url (title))',
  '[link](/url "title \\"&quot;")',
  '[link](/url "title "and" title")',
  '[link [foo [bar]]](/uri)',
  '[link [bar](/uri)',
  '[link \\[bar](/uri)',
  '[![moon](moon.jpg)](/uri)',
  '*[foo*](/uri)',
  '[foo`](/uri)`',
  '![foo](/url "title")',
  '![foo](<url>)',
  // #69790: parens in a link address or title
  'See [Wikipedia](https://en.wikipedia.org/wiki/Foo_(bar)) and ![Logo](https://example.com/a_(b).png)',
  '[Docs](https://example.com/docs "Read (the) docs")',
  '[a](x"y)',
  '`[fake](url "` [ok](https://example.com/ok)',
  '[a](x "unclosed) and [b](y)',
  '([t](C:\\dir\\)) and (see [t](http://x/a(b) here)',
  // #69878: blank lines at the end of a code block
  '```\nconst x = 1\n\n```',
  '```\nconst x = 1\n\n\n```',
  '```\n\n```',
  '# Note\n\n```sh\nnpm i\n',
  '- a\n  ```\n  x\n\nafter\n',
  '> ```\n> x\n>\n\nafter\n',
  '- a\n  ```\n  x\n  \n- b'
]

const reference = new MarkdownIt()

// The reader is looser than CommonMark on purpose (raw hrefs, literal escapes), but its code blocks and tables are not.
function codeAndTables(html: string, editor: boolean) {
  const root = document.createElement('div')
  root.innerHTML = html
  return {
    // Every code line ends in a newline, as in the reference; the editor's pre adds one only after a blank last line.
    code: Array.from(root.querySelectorAll('pre'), ({ textContent: code = '' }) =>
      code ? `${editor ? code.replace(/\n$/, '') : code.replace(/\n?$/, '')}\n` : code
    ),
    tables: Array.from(root.querySelectorAll('table'), (table) =>
      Array.from(table.querySelectorAll('th'), (cell) => cell.textContent?.trim())
    )
  }
}

// Rows whose links this reader keeps raw on purpose: no `<…>` addresses, escapes, `'…'`/`(…)` titles or nested brackets.
const RAW_LINK_ROWS = new Set([
  '[link](<>)',
  '[link](/my uri)',
  '[a](<b)c>)',
  '[link](\\(foo\\))',
  '[link](foo\\(and\\(bar\\))',
  '[link](<foo(and(bar)>)',
  '[link](foo\\)\\:)',
  '[link](/url "title")\n[link](/url \'title\')\n[link](/url (title))',
  '[link](/url "title \\"&quot;")',
  '[link](/url "title "and" title")',
  '[link [foo [bar]]](/uri)',
  '![foo](<url>)',
  '[a](x "unclosed) and [b](y)',
  '([t](C:\\dir\\)) and (see [t](http://x/a(b) here)'
])

// Each link or image as kind, address and title, the reference's address decoded back from its URL escaping.
function links(html: string, editor: boolean) {
  const root = document.createElement('div')
  root.innerHTML = html
  return Array.from(root.querySelectorAll('a[href], img'), (element) => {
    const address =
      element.getAttribute('href') ??
      element.getAttribute('src') ??
      element.getAttribute('data-workspace-path') ??
      ''
    return `${element.tagName}:${editor ? address : decodeURI(address)}:${element.getAttribute('title') ?? ''}`
  })
}

it.each(CORPUS.map((markdown) => [JSON.stringify(markdown), markdown]))(
  'reads %s as CommonMark does, and saving it reads back the same note',
  (_name, markdown) => {
    const { scope, html } = load(markdown)

    expect(codeAndTables(html, true)).toEqual(codeAndTables(reference.render(markdown), false))
    if (!RAW_LINK_ROWS.has(markdown)) {
      expect(links(html, true)).toEqual(links(reference.render(markdown), false))
    }
    expect(load(currentMarkdown(scope)).html).toBe(html)
  }
)
