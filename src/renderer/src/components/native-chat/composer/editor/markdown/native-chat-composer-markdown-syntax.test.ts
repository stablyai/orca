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

  it('leaves delimiters inside paths and filenames as text', () => {
    expect(
      styled(
        'edit src/__init__.py, [__init__.py](x), __icon__.webmanifest, src/*.ts or lib/*.js, but (_src/app.ts_) is'
      ).marks
    ).toEqual(['link:[__init__.py](x)', 'emphasis:_src/app.ts_'])
  })

  it('hides the brackets and target of a link, but not a bare address or one inside code', () => {
    const text = 'see [the **docs**](https://x.dev/a_b) or https://x.dev and `[a](b)`'
    const { syntax } = readMarkdownSyntax(text)
    const link = syntax.marks.find((mark) => mark.mark === 'link')!
    expect(text.slice(link.from, link.from + link.open)).toBe('[')
    expect(text.slice(link.to - link.close, link.to)).toBe('](https://x.dev/a_b)')
    expect(styled(text).marks).toEqual([
      'link:[the **docs**](https://x.dev/a_b)',
      'strong:**docs**',
      'code:`[a](b)`'
    ])
  })

  it('preserves single tildes and only styles double tildes as strikethrough', () => {
    expect(styled('> Average 20~30 min, $3.5~$5 (and ~~not~~)').marks).toEqual(['strike:~~not~~'])
    expect(styled('소형~중소형 … 20~30분, ~~취소~~').marks).toEqual(['strike:~~취소~~'])
  })

  it('finds headings inside quotes and lists, and survives a bare carriage return', () => {
    expect(styled('> # Title\n- ## Sub').lines).toEqual(['0:quote', '0:h1', '1:h2'])
    expect(styled('#\ntext').lines).toEqual(['0:h1'])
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
