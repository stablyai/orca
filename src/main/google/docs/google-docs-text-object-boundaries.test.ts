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

it('numbers list items as the doc shows them', () => {
  const item = (content: string, listId?: string, nestingLevel?: number) => ({
    paragraph: {
      elements: [{ textRun: { content: `${content}\n` } }],
      ...(listId ? { bullet: { listId, nestingLevel } } : {})
    }
  })
  const numbered = {
    listProperties: { nestingLevels: [{ glyphType: 'DECIMAL' }, { glyphType: 'ALPHA' }] }
  }
  const fromZero = (glyphType: string) => ({
    listProperties: { nestingLevels: [{ glyphType, startNumber: 0 }] }
  })
  const doc = DocumentSchema.parse({
    documentId: 'runbook',
    tabs: [
      {
        documentTab: {
          lists: {
            steps: numbered,
            checks: numbered,
            options: fromZero('ALPHA'),
            phases: fromZero('DECIMAL'),
            notes: {}
          },
          body: {
            content: [
              item('Stop', 'steps'),
              item('Back up', 'steps'),
              item('Database', 'steps', 1),
              item('Files', 'steps', 1),
              item('Restart', 'steps'),
              item('Web', 'steps', 1),
              item('If step 2 fails, stop.'),
              item('Tell the team', 'steps'),
              item('Logs', 'checks'),
              item('Alerts', 'checks'),
              item('Retry', 'options'),
              item('Roll back', 'options'),
              item('Plan', 'phases'),
              item('Build', 'phases'),
              item('Bullet', 'notes'),
              item('Bullet', 'notes')
            ]
          }
        }
      }
    ]
  })
  expect(renderDocument(doc).text.split('\n')).toEqual([
    '1. Stop',
    '2. Back up',
    '  1. Database',
    '  2. Files',
    '3. Restart',
    '  1. Web',
    'If step 2 fails, stop.',
    '4. Tell the team',
    '1. Logs',
    '2. Alerts',
    '1. Retry',
    '2. Roll back',
    '0. Plan',
    '1. Build',
    '- Bullet',
    '- Bullet'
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
