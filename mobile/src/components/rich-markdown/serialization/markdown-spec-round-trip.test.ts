// @vitest-environment happy-dom
import MarkdownIt from 'markdown-it'
import { expect, it } from 'vitest'
import { openEditorSurface as load } from '../document/rich-markdown-editor-host.test-support'
import { currentMarkdown } from '../editing/editor-content'

// CommonMark 0.31 / GFM spec examples for blocks the note reader parses itself, then inputs from note bug reports.
const CORPUS: readonly string[] = [
  // Indented code blocks
  '    a simple\n      indented code block',
  '1.  foo\n\n    - bar',
  '    <a/>\n    *hi*\n\n    - one',
  '    chunk1\n\n    chunk2\n  \n \n \n    chunk3',
  '    chunk1\n      \n      chunk2',
  'Foo\n    bar',
  '    foo\nbar',
  '        foo\n    bar',
  '\n    \n    foo\n    ',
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
  '| abc | defghi |\n:-: | -----------:\nbar | baz',
  '| abc | def |\n| --- |\n| bar |',
  // #69420: delimiter rows of one or two dashes
  '| Name | Size |\n|:-|-:|\n| a | 1 |',
  '| a | b |\n|-|-|\n| 1 | 2 |',
  'a | b\n-|-\n1 | 2',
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
  '- a\n  ```\n  x\n  \n- b',
  // #69572: an indented code block read as prose
  'Run this:\n\n    # install deps\n    - not a list\n    x = a * b * c',
  'Run this:\n\n\t# install deps\n\t- not a list',
  '    a\n \t- literal\n  \t\tdeeper',
  '    a\n    \u2003',
  '> a\n>\n    *b*',
  // #74941: a checklist with plain items
  '- [ ] Standup\n- [ ] Review PR\n- Lunch\n\n- [ ] a\n- b',
  // #74949: a block after a nested list under a cleared or fence-like task
  '- [ ]\n  - [x] flights\n\n  Renew passport first.\n- [ ] Groceries',
  '- [ ] ```js\n  - [x] flights\n\n  Renew passport first.\n- [ ] Groceries'
]

const reference = new MarkdownIt({ html: true })

// The reader is looser than CommonMark on purpose (raw hrefs, literal escapes), but its code blocks and tables are not.
function codeAndTables(html: string, editor: boolean) {
  const root = document.createElement('div')
  root.innerHTML = html
  return {
    // Every code line ends in a newline, as in the reference; the editor's pre adds one only after a blank last line.
    code: Array.from(root.querySelectorAll('pre'), ({ textContent: code = '' }) =>
      code ? `${editor ? code.replace(/\n$/, '') : code.replace(/\n?$/, '')}\n` : code
    ),
    // Header cells with their alignment, then body rows cut to the header's width (the editor keeps a wider row's extra cells).
    tables: Array.from(root.querySelectorAll('table'), (table) => {
      const head = Array.from(table.querySelectorAll('th'), (cell) => {
        const style = /text-align:\s*(\w+)/.exec(cell.getAttribute('style') ?? '')?.[1]
        return `${cell.getAttribute('align') ?? style ?? ''}:${cell.textContent?.trim()}`
      })
      const body = Array.from(table.querySelectorAll('tbody tr'), (row) =>
        Array.from(row.children, (cell) => cell.textContent?.trim()).slice(0, head.length)
      )
      return [head, ...body]
    })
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

// CommonMark §5.2: a block indented to an item's content stays in it, also after a nested list
// (Example 325); GFM tasks may be numbered.
it.each([
  '- one\n\n  two',
  '- one\n\n two',
  '1.  foo\n\n    - bar',
  '- one\n\n  two\nlazy',
  '1. [ ] a\n2. [x] b',
  '3. [ ] a\n   - [x] b\n4. [ ] c',
  '* foo\n  * bar\n\n  baz',
  '- [ ] Trip\n  - [x] flights\n\n  Renew passport first.\n  - hotel\n- [ ] Groceries',
  '1. Trip\n   - flights\n     - aisle\n\n     Ask at the desk.\n\n   ```\n   check-in\n   ```\n2. Groceries',
  '- Trip\n\n  Pack light.\n  - flights\n\n  Renew passport first.',
  '- Trip\n  - flights\n\n  &#35; not a heading',
  // §5.3: a blank line beside an item's code block keeps the list loose
  '1. Install:\n\n   ```sh\n   pnpm install\n   ```\n2. Run:',
  '- [ ] task\n  ~~~\n  x\n  ~~~\n\n  note\n- [ ] next',
  '- a\n  ```\n  x\n  ```\n\n  ```\n  y\n  ```\n- b',
  '> - a\n>\n>       code\n> - b',
  // §2.2: a tab after the marker stops at column 4, so a tab-indented block below stays in the item
  '-\tone\n\n\ttwo',
  '1.\tone\n\n\ttwo\n2.\tthree',
  '-\tone\n\n \t    code',
  // §4.6: an HTML line indented to an item's content stays in it, and the steps below keep their level
  '1. a\n   - b\n     <!-- c -->\n   - d\n2. e',
  '- [ ] a\n  <details>\n  t\n  </details>\n- [x] b',
  '- a\n\n  <!-- c -->\noutside',
  '- step\n  <!-- c -->\nTitle\n===\n\ntext',
  '1. Install\n   - Run it\n\n     <!-- note -->\n   **Tip:** restart.\n\n   More\n   - Check it\n2. Done',
  '- a\n  <details>\n - b\n- c'
])('saves %j so CommonMark reads the same list items', (markdown) => {
  expect(reference.render(currentMarkdown(load(markdown).scope))).toBe(reference.render(markdown))
})

// An authored break in its own item paragraph is no caret placeholder; lists write every `<br>` form as `<br />`.
it.each([
  ['- a\n\n  <br />', '- a\n\n  <br />'],
  ['- [ ] a\n\n  <br />', '- [ ] a\n\n  <br />'],
  ['1. a\n\n   <br />\n2. b', '1. a\n\n   <br />\n2. b'],
  ['- a\n\n  <br />\n\n  b', '- a\n\n  <br />\n\n  b'],
  ['- a\n\n  <br>', '- a\n\n  <br />']
])('keeps the authored break in %j when saving', (markdown, saved) => {
  expect(currentMarkdown(load(markdown).scope)).toBe(saved)
})

it('preserves lazy quote paragraphs without pulling outside blocks into the quote on save', () => {
  const cases = [
    [
      '> To be, or not to be,\nthat is the question.',
      '> To be, or not to be,\n> that is the question.'
    ],
    [
      '> [!WARNING]\n> Back up your data\nbefore you upgrade.',
      '> [!WARNING]\n> Back up your data\n> before you upgrade.'
    ],
    ['> > Original message\nwrapped line', '> > Original message\n> > wrapped line'],
    ['> > a\n> b', '> > a\n> > b'],
    [
      '> > para\n>\tcontinued\n\n> a `\n>\tfoo\n> # H\n> b `',
      '> > para\n> >   continued\n\n> a `foo # H b`'
    ],
    ['> > a\n> b &amp; c \\# d\te', '> > a\n> > b & c \\# d\te'],
    ['> \t> a', '> ```\n> > a\n> ```'],
    ['> \t> a\n> b', '> ```\n> > a\n> ```\n>\n> b'],
    ['> > > a\n> b\nc', '> > > a\n> > > b\n> > > c'],
    ['> - item one\ncontinued', '> - item one\n> continued'],
    ['> foo\nbar\n===', '> foo\n\nbar\n==='],
    ['> foo\nbar\n--', '> foo\n\nbar\n--'],
    ['> foo\n\t--', '> foo\n\n--'],
    ['> foo\n\t===', '> foo\n\n==='],
    ['> title\n> ===', '> title\n> ==='],
    ['> title\n> --', '> title\n> --'],
    ['> note\n| a | b |\n|---|---|\n| 1 | 2 |', '> note\n\n| a | b |\n| --- | --- |\n| 1 | 2 |'],
    [
      '> note\ncontinued\n| a | b |\n|---|---|\n| 1 | 2 |',
      '> note\n> continued\n\n| a | b |\n| --- | --- |\n| 1 | 2 |'
    ],
    ['> ```\n> =======\n> ```', '> ```\n> =======\n> ```'],
    ['> a\n2. b', '> a\n\n2. b'],
    ['> a\n*', '> a\n\n*'],
    ['> [foo]: /url\noutside', '> [foo]: /url\n\noutside'],
    ['> - ```\n>   code\noutside', '> - ```\n>   code\n>   ```\n\noutside'],
    ['> a\n#', '> a\n\n#'],
    ['> a\n\noutside', '> a\n\noutside'],
    // An item's second paragraph under a callout keeps its indent, not a spelled-out `&#32;`
    ['> [!TIP]\n> 1. a\n>\n>    b\n> 2. c', '> [!TIP]\n> 1. a\n>\n>    b\n> 2. c'],
    ['> Steps:\n> - a\n>   - b\n>\n>     c', '> Steps:\n> - a\n>   - b\n>\n>     c'],
    ['>  1. a\n>\n>    outside\n> - b\n>   c', '>  1. a\n>\n>    outside\n> - b\n>   c'],
    [
      '> [!TIP]\n> - Setup\n>   - Pick a plan\n>\n>     | Plan | Price |\n>     | --- | --- |\n>     | Pro | 10 |\n>\n>     Then restart the app.\n> - Done',
      '> [!TIP]\n> - Setup\n>   - Pick a plan\n>\n>     | Plan | Price |\n>     | --- | --- |\n>     | Pro | 10 |\n>\n>     Then restart the app.\n> - Done'
    ]
  ] as const
  for (const [markdown, saved] of cases) {
    expect(currentMarkdown(load(markdown).scope), markdown).toBe(saved)
    expect(currentMarkdown(load(saved).scope), saved).toBe(saved)
  }
})
