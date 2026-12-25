import { expect, it } from 'vitest'
import { DocumentSchema, documentTexts, findInDocument, renderDocument } from './google-docs-text'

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

it('reads person and date chips while edits still split text at them', () => {
  const doc = DocumentSchema.parse({
    documentId: 'handoff',
    body: {
      content: [
        {
          paragraph: {
            elements: [
              { startIndex: 1, textRun: { content: 'Owner ' } },
              {
                startIndex: 7,
                person: { personProperties: { name: 'Ada', email: 'ada@example.org' } }
              },
              { startIndex: 8, textRun: { content: ' and ' } },
              { startIndex: 13, person: { personProperties: { email: 'lin@example.org' } } },
              { startIndex: 14, textRun: { content: ', due ' } },
              {
                startIndex: 20,
                dateElement: {
                  dateElementProperties: { displayText: 'Dec 10, 2026' },
                  suggestedDeletionIds: ['suggestion-2']
                }
              },
              { startIndex: 21, textRun: { content: '.\n' } }
            ]
          }
        }
      ]
    }
  })
  expect(renderDocument(doc)).toEqual({
    text: 'Owner Ada (ada@example.org) and lin@example.org, due [-Dec 10, 2026-].',
    suggestions: 1
  })
  const texts = documentTexts(doc)
  expect(texts.map((text) => text.text)).toEqual(['Owner ', ' and ', ', due ', '.\n'])
  expect(texts.map((text) => text.at[0])).toEqual([1, 8, 14, 21])
  expect(findInDocument(texts, 'Ada', true)).toEqual([])
  expect(findInDocument(texts, 'Dec 10', true)).toEqual([])
})

it('keeps a quote across a styled hyperlink usable for exact edits', () => {
  const link = { url: 'https://example.test/spec' }
  const elements = [
    { startIndex: 1, textRun: { content: 'See ' } },
    { startIndex: 5, textRun: { content: 'the ', textStyle: { link } } },
    { startIndex: 9, textRun: { content: 'brief ', textStyle: { link, bold: true } } },
    { startIndex: 15, textRun: { content: 'for details' } }
  ]
  const doc = DocumentSchema.parse({
    documentId: 'checklist',
    body: { content: [{ paragraph: { elements } }] }
  })
  const rendered = renderDocument(doc).text
  expect(rendered).toBe(
    'See the brief for details\n\nLinks\n- the brief (https://example.test/spec)'
  )
  const quote = rendered.split('\n')[0]!
  expect(findInDocument(documentTexts(doc), quote, true)).toHaveLength(1)
})
