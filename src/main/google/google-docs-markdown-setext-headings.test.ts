import { expect, it } from 'vitest'
import { markdownToDocText } from './google-docs-markdown'

it('turns a paragraph underlined with = or - into a heading', async () => {
  const { text, paragraphs } = await markdownToDocText(
    ['Release *notes*', '=====', 'What', 'changed', '---', 'Body'].join('\n')
  )

  expect(text).toBe('Release notes\nWhat changed\nBody')
  expect(paragraphs.map((paragraph) => paragraph.heading)).toEqual([1, 2, undefined])
})

it('keeps --- a divider under a blank line, a list item or a quote', async () => {
  const { text, paragraphs } = await markdownToDocText(
    ['Intro', '', '---', '- item', '---', '> quote', '---', 'End'].join('\n')
  )

  expect(text).toBe('Intro\nitem\nquote\nEnd')
  expect(paragraphs.some((paragraph) => paragraph.heading)).toBe(false)
})
