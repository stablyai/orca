import { expect, it } from 'vitest'
import { DocumentSchema, documentTexts, findInDocument } from './google-docs-text'

it('matches across styled text runs but never across an inline object', () => {
  const doc = DocumentSchema.parse({
    documentId: 'abcdefghijklmnopqrs',
    tabs: [
      {
        tabProperties: { tabId: 'tab-1' },
        documentTab: {
          body: {
            content: [
              {
                paragraph: {
                  elements: [
                    { startIndex: 1, textRun: { content: 'A' } },
                    { startIndex: 2, textRun: { content: 'B\n' } }
                  ]
                }
              },
              {
                paragraph: {
                  elements: [
                    { startIndex: 4, textRun: { content: 'A' } },
                    { startIndex: 5, inlineObjectElement: { inlineObjectId: 'image' } },
                    { startIndex: 6, textRun: { content: 'B\n' } }
                  ]
                }
              }
            ]
          }
        }
      }
    ]
  })
  const texts = documentTexts(doc)
  const matches = findInDocument(texts, 'AB', true)
  expect(matches).toHaveLength(1)
  expect(matches[0]?.text.tabId).toBe('tab-1')
  expect(matches[0]?.text.at.slice(0, 2)).toEqual([1, 2])
  expect(findInDocument(texts, 'B', true).map((match) => match.text.at[match.start])).toEqual([
    2, 6
  ])
})
