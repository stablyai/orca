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

function links(text: string) {
  const { syntax } = readMarkdownSyntax(text)
  return syntax.links.map((link) => ({
    label: text.slice(link.from, link.labelTo),
    url: text.slice(link.labelTo, link.to)
  }))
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
    ).toEqual(['emphasis:_src/app.ts_'])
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

  it('extracts inline Markdown link label and URL spans across chunks and edge cases', () => {
    expect(links('for this [task](https://app.example.com/1/123?focus=true) here')).toEqual([
      { label: '[task]', url: '(https://app.example.com/1/123?focus=true)' }
    ])

    const multiChunk =
      'intro paragraph\n\nsecond [first](https://example.com/1)\n\n```ts\nconst x = 1\n```\n\nafter [second](https://example.com/2)'
    const { syntax } = readMarkdownSyntax(multiChunk)
    expect(syntax.links).toEqual([
      {
        from: multiChunk.indexOf('[first]'),
        labelTo: multiChunk.indexOf('(https://example.com/1)'),
        to: multiChunk.indexOf('(https://example.com/1)') + '(https://example.com/1)'.length
      },
      {
        from: multiChunk.indexOf('[second]'),
        labelTo: multiChunk.indexOf('(https://example.com/2)'),
        to: multiChunk.indexOf('(https://example.com/2)') + '(https://example.com/2)'.length
      }
    ])
    expect(links(multiChunk)).toEqual([
      { label: '[first]', url: '(https://example.com/1)' },
      { label: '[second]', url: '(https://example.com/2)' }
    ])

    expect(links('[label](https://example.com/path_(1))')).toEqual([
      { label: '[label]', url: '(https://example.com/path_(1))' }
    ])
    expect(links('[label](<https://example.com/a b>)')).toEqual([
      { label: '[label]', url: '(<https://example.com/a b>)' }
    ])
    expect(links('[label](https://example.com "a](b")')).toEqual([
      { label: '[label]', url: '(https://example.com "a](b")' }
    ])
    expect(links('[code `](` here](https://example.com)')).toEqual([
      { label: '[code `](` here]', url: '(https://example.com)' }
    ])
    expect(links('[escaped \\] bracket](https://example.com)')).toEqual([
      { label: '[escaped \\] bracket]', url: '(https://example.com)' }
    ])
    expect(links('[foo\\\\](https://example.com)')).toEqual([
      { label: '[foo\\\\]', url: '(https://example.com)' }
    ])
    expect(links('[line1\nline2](https://example.com)')).toEqual([
      { label: '[line1\nline2]', url: '(https://example.com)' }
    ])
    expect(links('[![alt](https://example.com/a.png)](https://example.com)')).toEqual([
      { label: '[![alt](https://example.com/a.png)]', url: '(https://example.com)' }
    ])

    const formatted = '[**bold** and `code`](https://example.com)'
    expect(links(formatted)).toEqual([
      { label: '[**bold** and `code`]', url: '(https://example.com)' }
    ])
    expect(styled(formatted).marks).toEqual(['strong:**bold**', 'code:`code`'])
  })

  it('skips non-inline links, images, empty destinations, and links inside code', () => {
    expect(links('<https://example.com>')).toEqual([])
    expect(links('https://example.com')).toEqual([])
    expect(links('[ref][1]\n\n[1]: https://example.com')).toEqual([])
    expect(links('![alt](https://example.com/a.png)')).toEqual([])
    expect(links('[empty]()')).toEqual([])
    expect(links('`[not](https://example.com)`')).toEqual([])
    expect(links('```md\n[not](https://example.com)\n```')).toEqual([])
    expect(links('```md\n[not](https://example.com)')).toEqual([])
  })
})
