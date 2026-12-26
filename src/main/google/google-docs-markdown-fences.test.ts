import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

it('preserves nested and mismatched fences as code until the outer fence closes', async () => {
  const source = ['````md', '```js', '**literal**', '```', '~~~', '    ````', '# Heading'].join(
    '\n'
  )
  const { text, spans, paragraphs } = await markdownToDocText(source)
  expect(text).toBe('```js\n**literal**\n```\n~~~\nHeading')
  expect(spans.filter((span) => span.code).map((span) => text.slice(span.start, span.end))).toEqual(
    ['```js', '**literal**', '```', '~~~']
  )
  expect(paragraphs.at(-1)?.heading).toBe(1)
})
