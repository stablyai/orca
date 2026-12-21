import { expect, it } from 'vitest'
import { parseMobileMarkdownTree } from './mobile-markdown-tree'

it('keeps Markdown punctuation in picked names and distinguishes a paired bot with the same id', () => {
  const source =
    'Ask [Bot: **Nora**](bot:b1) and [Bot: A\\[B\\]](bot:b1@client:remote). @Nora `[Bot: Nora](bot:b1)`'
  const [paragraph] = parseMobileMarkdownTree(source, false, true).children
  expect(paragraph?.type === 'paragraph' && paragraph.children).toEqual([
    { type: 'text', value: 'Ask ' },
    { type: 'mention', value: '**Nora**', bot: { name: '**Nora**', localId: 'b1' } },
    { type: 'text', value: ' and ' },
    { type: 'mention', value: 'A[B]', bot: { name: 'A[B]', localId: undefined } },
    { type: 'text', value: '. @Nora ' },
    { type: 'inlineCode', value: '[Bot: Nora](bot:b1)' }
  ])
})
