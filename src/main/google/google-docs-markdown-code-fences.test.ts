import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

function codeLines(markdown: string) {
  const converted = markdownToDocText(markdown)
  return {
    lines: converted.text.split('\n'),
    styled: converted.paragraphs.filter((paragraph) => paragraph.heading || paragraph.list),
    code: converted.spans.filter((span) => span.code).length
  }
}

it('keeps a ~~~ block as code', () => {
  expect(codeLines('Setup:\n\n~~~bash\n# install\n- not a list\n~~~\n\nDone')).toEqual({
    lines: ['Setup:', '# install', '- not a list', 'Done'],
    styled: [],
    code: 2
  })
})

it('ends a ```` block only at a fence as long, keeping the ``` lines inside', () => {
  expect(codeLines('````md\n```js\n# title\n```\n````\nAfter')).toEqual({
    lines: ['```js', '# title', '```', 'After'],
    styled: [],
    code: 3
  })
})

it('still reads a plain ``` block as code', () => {
  expect(codeLines('```\n# not a heading\n```\n# Heading')).toEqual({
    lines: ['# not a heading', 'Heading'],
    styled: [{ start: 16, end: 23, heading: 1 }],
    code: 1
  })
})
