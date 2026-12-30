import { describe, expect, it } from 'vitest'
import { readMarkdownSyntax } from './native-chat-composer-markdown-syntax'

// Each styled run as the text it covers, so expectations read as Markdown.
function styled(text: string) {
  const { syntax } = readMarkdownSyntax(text)
  return {
    marks: syntax.marks.map((mark) => `${mark.mark}:${text.slice(mark.from, mark.to)}`),
    lines: syntax.lines.map((line) => `${line.line}:${line.style}`),
    bullets: syntax.bullets.map((bullet) => text.slice(bullet.from, bullet.to)),
    tasks: syntax.tasks.map((task) => text.slice(task.from, task.to)),
    code: syntax.code.map((block) => ({
      lines: [block.open, block.close],
      language: block.language,
      body: text.slice(block.body.from, block.body.to)
    }))
  }
}

describe('composer Markdown syntax', () => {
  it('styles runs, lines, lists and fenced code at their offsets', () => {
    expect(
      styled(
        '# Plan\nFix **this** and _that_, `x()` ~~not~~.\n- [ ] one\n- [x] two\n1. three\n> note\n\n---\n```py\ndef f():\n  pass\n```\nafter'
      )
    ).toEqual({
      marks: ['strong:**this**', 'emphasis:_that_', 'code:`x()`', 'strike:~~not~~'],
      lines: ['0:h1', '5:quote', '7:rule'],
      bullets: ['-', '-'],
      tasks: ['[ ]', '[x]'],
      code: [{ lines: [8, 11], language: 'py', body: 'def f():\n  pass' }]
    })
  })

  it('styles a table by its header, separator and rows', () => {
    const table = styled('intro\n\n| a | **b** |\n| --- | --- |\n| 1 | 2 |')
    expect(table.lines).toEqual(['2:table-header', '3:table-separator', '4:table'])
    expect(table.marks).toEqual(['strong:**b**'])
    expect(styled('a | b\n--- | ---\n1 | 2').lines).toEqual([
      '0:table-header',
      '1:table-separator',
      '2:table'
    ])
    // Pipes without a separator are plain text.
    expect(styled('| a | b |').lines).toEqual([])
  })

  it('ends a fence that a bare list marker holds where its item ends', () => {
    expect(styled('-\n  ```js\n`x`').marks).toEqual(['code:`x`'])
    expect(styled('1.\n   ```\n**b**').marks).toEqual(['strong:**b**'])
    // An empty item's text starts one past its marker, however many spaces follow it.
    expect(styled('-   \n  ```\n**c**').marks).toEqual(['strong:**c**'])
  })

  it('closes a fence indented four columns under the text of its list item', () => {
    expect(styled('10. item\n\n    ```js\n    x\n    ```').code).toEqual([
      { lines: [2, 4], language: 'js', body: '    x' }
    ])
  })

  it('ends an empty list item at a blank line right after it', () => {
    expect(styled('-\n\n  ```\n**c**\n```\n**d**').marks).toEqual(['strong:**d**'])
    const indented = styled('+\n\n    ```\n**b**')
    expect(indented.code).toEqual([])
    expect(indented.marks).toEqual(['strong:**b**'])
    // A checkbox alone is the item's text, so the item holds what is indented under it.
    expect(styled('- [ ]\n\n  ```\n  a\n **x**').marks).toEqual(['strong:**x**'])
  })

  it('resolves a reference in a block that ends in open HTML', () => {
    expect(styled('[r]: /url\n\n[r]\n<!--').marks).toEqual(['link:[r]'])
  })

  it('matches a reference to a definition by the label as written', () => {
    expect(styled('[a&amp;b]: /url\n\n[x][a&b]').marks).toEqual([])
    expect(styled('[a&amp;b]: /url\n\n[x][a&amp;b]').marks).toEqual(['link:[x][a&amp;b]'])
    // A line break encoded in the address stays encoded in the rebuilt definition.
    expect(styled('[r]: <https://example.com/a&#10;b>\n\n[go][r]').marks).toEqual(['link:[go][r]'])
  })

  it('reads a fence four columns in as indented code or paragraph text', () => {
    expect(styled('Run:\n    ```\nthen **bold** here').marks).toEqual(['strong:**bold**'])
    for (const text of ['    ```js\nthen **bold** here', '\t```\nthen **bold** here']) {
      expect(styled(text).code).toEqual([])
      expect(styled(text).marks).toEqual(['strong:**bold**'])
    }
  })

  it('reads a lone tag opening a later list item as HTML', () => {
    expect(styled('- a\n- <x>\n  ```\n  ```\n    **x**').marks).toEqual([])
  })

  it('styles a link label, hiding its brackets and address, and a bare address whole', () => {
    const text = 'see [**the** docs](https://x.dev/a) or <https://y.dev>'
    const { syntax } = readMarkdownSyntax(text)
    expect(
      syntax.marks.map((mark) => [
        mark.mark,
        text.slice(mark.from, mark.from + mark.open),
        text.slice(mark.from + mark.open, mark.to - mark.close),
        text.slice(mark.to - mark.close, mark.to)
      ])
    ).toEqual([
      ['link', '[', '**the** docs', '](https://x.dev/a)'],
      ['strong', '**', 'the', '**'],
      ['link', '<', 'https://y.dev', '>']
    ])
    expect(styled('go to https://z.dev now').marks).toEqual(['link:https://z.dev'])
  })

  it('hides an empty label link and a link over dedented list lines by their markers', () => {
    const parts = (text: string) =>
      readMarkdownSyntax(text).syntax.marks.map((mark) => [
        text.slice(mark.from, mark.from + mark.open),
        text.slice(mark.from + mark.open, mark.to - mark.close),
        text.slice(mark.to - mark.close, mark.to)
      ])
    expect(parts('[](https://example.com)')).toEqual([['[', '', '](https://example.com)']])
    expect(parts('- item\n\n  [a](\n    https://x.dev\n  )')).toEqual([
      ['[', 'a', '](\n    https://x.dev\n  )']
    ])
  })

  it('links a reference only to a definition the parser reads as one', () => {
    // Inside HTML, the definition is HTML text.
    expect(styled('[r]\n\n<!--\n[r]: https://example.com\n-->').marks).toEqual([])
    // A definition may put its address on the next line.
    expect(styled('[label][r]\n\n[r]:\n  https://example.com').marks).toEqual(['link:[label][r]'])
    // A line that only looks like a definition styles nothing else in the message.
    const prose =
      '[r]\n\nother user prose here must stay plain\n\n[r]: https://example.com invalid title'
    expect(styled(prose).marks).toEqual(['link:https://example.com'])
  })

  it('links a reference to a definition written in a quote over two lines', () => {
    expect(styled('> [id]:\n> /url\n\n[x][id]').marks).toEqual(['link:[x][id]'])
  })

  it('styles a table in a list item after a blank line, not as indented code', () => {
    expect(styled('10. item\n\n    | a |\n    | --- |\n    | x |').lines).toEqual([
      '2:table-header',
      '3:table-separator',
      '4:table'
    ])
  })

  it('reads the text after a fence that HTML held as Markdown, and HTML after a list marker', () => {
    expect(styled('<!--\n```\n-->\nafter').code).toEqual([])
    expect(styled('- <!--\n\n  | a |\n  | --- |\n  | x |\n  -->').lines).toEqual([])
    // HTML in a list item ends with the item, so a fence after it is code.
    expect(styled('- <!--\n\n```js\nconst x=1\n```').code).toEqual([
      { lines: [2, 4], language: 'js', body: 'const x=1' }
    ])
    // `2.` under a paragraph opens no item, so the rows below are indented code.
    expect(styled('intro\n2. release\n\n    | a |\n    | --- |\n    | x |').lines).toEqual([])
  })

  it('reads a list item chunk as the parser reads the item: its exit, tabs and indented code', () => {
    expect(styled('10. item\n\n    <div>\n    literal\nout **bold**').marks).toEqual([
      'strong:**bold**'
    ])
    expect(styled('1. item\n\n\t   **x**').marks).toEqual([])
    expect(styled('    - literal\n\n      | a |\n      | --- |').lines).toEqual([])
    expect(styled('| a |\n| --- |\n2. item\n\n    | b |\n    | --- |').lines).toEqual([
      '0:table-header',
      '1:table-separator',
      '4:table-header',
      '5:table-separator'
    ])
  })

  it('finds the list item that holds a chunk past lazy lines and narrower nested items', () => {
    expect(styled('- a\nlazy\n\n    - c').bullets).toEqual(['-', '-'])
    expect(styled('1. a\n   - b\n\n    - c').bullets).toEqual(['-', '-'])
    expect(styled('- a\nlazy\n\n  para\n===').lines).toEqual([])
    const lazyFence = styled('- [x] d\n`c`\n   ```\n[r]\n[r]: http://x\n  - [ ] z')
    // The unclosed fence in the item ends with it, at `[r]`, and stays plain; the definition-like
    // line after it is paragraph text.
    expect(lazyFence.code).toEqual([])
    expect(lazyFence.marks).toEqual(['code:`c`', 'link:http://x'])
    expect(lazyFence.tasks).toEqual(['[x]', '[ ]'])
  })

  it('reads a fence right under an HTML line as HTML text', () => {
    const html = styled('<div>\n```js\n\n[l](u) **b**')
    expect(html.code).toEqual([])
    expect(html.marks).toEqual(['link:[l](u)', 'strong:**b**'])
    expect(styled('<custom>\n```\n\n**b**').marks).toEqual(['strong:**b**'])
  })

  it('keeps a fence inside an HTML comment as HTML', () => {
    const commented = styled('<!--\n\n```\n```\n\n| a |\n| --- |\n-->')
    expect(commented.lines).toEqual([])
    expect(commented.code).toEqual([])
  })

  it('reads an HTML block across blank lines as one block', () => {
    expect(styled('<!--\n\n| a |\n| --- |\n| x |\n-->').lines).toEqual([])
    expect(styled('<!--\n\n| a |\n-->\n\n| b |\n| --- |').lines).toEqual([
      '5:table-header',
      '6:table-separator'
    ])
  })

  it('leaves delimiters inside paths and filenames as text', () => {
    expect(
      styled(
        'edit src/__init__.py, [__init__.py](x), __icon__.webmanifest, src/*.ts or lib/*.js, but (_src/app.ts_) is'
      ).marks
    ).toEqual(['link:[__init__.py](x)', 'emphasis:_src/app.ts_'])
  })

  it('preserves single tildes and only styles double tildes as strikethrough', () => {
    expect(styled('> Average 20~30 min, $3.5~$5 (and ~~not~~)').marks).toEqual(['strike:~~not~~'])
    expect(styled('소형~중소형 … 20~30분, ~~취소~~').marks).toEqual(['strike:~~취소~~'])
  })

  it('finds headings inside quotes and lists, and survives a bare carriage return', () => {
    expect(styled('> # Title\n- ## Sub').lines).toEqual(['0:quote', '0:h1', '1:h2'])
    expect(styled('#\ntext').lines).toEqual([])
    expect(styled('progress\r# done').marks).toEqual([])
  })

  it('ignores setext underlines so a dash below text stays plain or becomes a rule', () => {
    expect(styled('concerns\n-').lines).toEqual([])
    expect(styled('concerns\n- ').lines).toEqual([])
    expect(styled('concerns\n=').lines).toEqual([])
    expect(styled('concerns\n---').lines).toEqual(['1:rule'])
  })

  it('leaves an unclosed fence and its body plain instead of framing or parsing them as Markdown', () => {
    expect(styled('t\n```ts\nt')).toMatchObject({ code: [], marks: [], lines: [] })
    expect(styled('```py\n# comment\ndef __init__(self, *a, **kw):')).toMatchObject({
      code: [],
      marks: [],
      lines: []
    })
    // Once closed, only the fenced region becomes a code block; surrounding text stays Markdown.
    expect(styled('t\n```ts\nconst x = 1\n```\n**after**')).toMatchObject({
      code: [{ lines: [1, 3], language: 'ts', body: 'const x = 1' }],
      marks: ['strong:**after**']
    })
    // A list item's unclosed fence ends where the item does; a later closed fence still frames.
    expect(styled('- ```js\n  x\n```\nmore\n```').code).toEqual([
      { lines: [2, 4], language: '', body: 'more' }
    ])
    expect(styled('- ```\n  x\n**bold**').marks).toEqual(['strong:**bold**'])
  })
})
