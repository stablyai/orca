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
    ).toEqual(['emphasis:_src/app.ts_'])
  })

  it('finds headings inside quotes and lists, and survives a bare carriage return', () => {
    expect(styled('> # Title\n- ## Sub').lines).toEqual(['0:quote', '0:h1', '1:h2'])
    expect(styled('#\ntext').lines).toEqual(['0:h1'])
    expect(styled('progress\r# done').marks).toEqual([])
  })

  it('keeps an unclosed fence open to the end and leaves fence text out of the Markdown', () => {
    expect(styled('see\n```\n**not bold**').code).toEqual([
      { lines: [1, null], language: '', body: '**not bold**' }
    ])
    expect(styled('see\n```\n**not bold**').marks).toEqual([])
    // A list item's block ends where the item does; an unindented fence then opens its own block.
    const listed = styled('- ```js\n  x\n```\nmore')
    expect(listed.code).toEqual([
      { lines: [0, null], language: 'js', body: '  x' },
      { lines: [2, null], language: '', body: 'more' }
    ])
    expect(styled('- ```\n  x\n**bold**').marks).toEqual(['strong:**bold**'])
  })
})
