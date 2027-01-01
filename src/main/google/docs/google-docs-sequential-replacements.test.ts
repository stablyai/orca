import { expect, it } from 'vitest'
import { z } from 'zod'
import type { GoogleApi } from '../google-api-client'
import { replaceInDoc, type ReplacePair } from './google-docs'

const Batch = z.object({
  requests: z.array(
    z.object({
      replaceAllText: z.object({
        containsText: z.object({ text: z.string(), matchCase: z.boolean() }),
        replaceText: z.string()
      })
    })
  )
})

function documentApi(original: string | string[], cell?: string) {
  let saved = typeof original === 'string' ? [original] : [...original]
  if (cell !== undefined) {
    saved.push(cell)
  }
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  const api: GoogleApi = {
    email: 'writer@example.com',
    get: unexpected,
    bytes: unexpected,
    find: async (_service, _url, read) => {
      let startIndex = 1
      return read({
        documentId: 'document-123456789012345',
        revisionId: 'unchanged-revision',
        body: {
          content: saved.map((content, index) => {
            const paragraph = { elements: [{ startIndex, textRun: { content } }] }
            startIndex += content.length
            if (cell !== undefined && index === saved.length - 1) {
              return { table: { tableRows: [{ tableCells: [{ content: [{ paragraph }] }] }] } }
            }
            return { paragraph }
          })
        }
      })
    },
    send: async (_service, request, read) => {
      const replies = Batch.parse(request.json).requests.map(({ replaceAllText }) => {
        const { text, matchCase } = replaceAllText.containsText
        const expression = new RegExp(RegExp.escape(text), matchCase ? 'g' : 'gi')
        let occurrencesChanged = 0
        saved = saved.map((content) =>
          content.replace(expression, () => {
            occurrencesChanged++
            return replaceAllText.replaceText
          })
        )
        return { replaceAllText: { occurrencesChanged } }
      })
      const result = read({ replies })
      if (!result) {
        throw new Error('Unreadable batch response')
      }
      return result
    }
  }
  return { api, saved: () => saved.join('') }
}

it('replaces a copied table pipe in both the preview and the saved cell', async () => {
  const document = documentApi([], 'red|blue\n')
  await replaceInDoc(document.api, {
    ref: 'document-123456789012345',
    pairs: [
      { old: 'red\\|blue', new: 'red\\|green' },
      { old: 'red\\|green', new: 'teal\\|green' }
    ]
  })
  expect(document.saved()).toBe('teal|green\n')
})

it('replaces a literal escaped pipe inside a table cell', async () => {
  const document = documentApi([], '\\| Deploy\n')
  await replaceInDoc(document.api, {
    ref: 'document-123456789012345',
    pairs: [{ old: '\\| Deploy', new: 'Ship' }]
  })
  expect(document.saved()).toBe('Ship\n')
})

it('refuses a copied table pipe whose cell text also occurs outside a table without writing', async () => {
  const document = documentApi('red|blue\n', 'red|blue\n')
  await expect(
    replaceInDoc(document.api, {
      ref: 'document-123456789012345',
      pairs: [{ old: 'red\\|blue', new: 'green' }]
    })
  ).rejects.toThrow('Nothing changed.')
  expect(document.saved()).toBe('red|blue\nred|blue\n')
})

const refused: {
  name: string
  original: string
  pairs: ReplacePair[]
  all?: boolean
  matchCase?: boolean
}[] = [
  {
    name: 'a previous replacement creates a second match',
    original: 'alpha beta\n',
    pairs: [
      { old: 'alpha', new: 'beta' },
      { old: 'beta', new: 'gamma' }
    ],
    matchCase: true
  },
  {
    name: 'a previous replacement removes the later target even with --all',
    original: 'alpha beta\n',
    pairs: [
      { old: 'alpha beta', new: 'joined' },
      { old: 'beta', new: 'gamma' }
    ],
    all: true
  },
  {
    name: 'Greek sigma changes its lowercase shape after a prefix is removed',
    original: 'ΟΣ σ\n',
    pairs: [
      { old: 'Ο', new: ' ' },
      { old: 'σ', new: 'done' }
    ]
  },
  {
    name: 'an earlier dotted I must not shift replacement offsets',
    original: 'İ alpha beta\n',
    pairs: [
      { old: 'alpha', new: 'beta' },
      { old: 'beta', new: 'gamma' }
    ]
  },
  {
    name: 'dollar replacement tokens stay literal during the preview',
    original: 'alpha beta $&\n',
    pairs: [
      { old: 'alpha', new: '$&' },
      { old: 'beta', new: 'done' },
      { old: '$&', new: 'final' }
    ]
  }
]

it('validates every replacement against earlier replacements before changing the document', async () => {
  for (const example of refused) {
    const document = documentApi(example.original)
    await expect(
      replaceInDoc(document.api, { ref: 'document-123456789012345', ...example }),
      example.name
    ).rejects.toThrow('Nothing changed.')
    expect(document.saved()).toBe(example.original)
  }

  const all = documentApi('alpha beta\n')
  await replaceInDoc(all.api, {
    ref: 'document-123456789012345',
    pairs: [
      { old: 'alpha', new: 'beta' },
      { old: 'beta', new: 'gamma' }
    ],
    all: true
  })
  expect(all.saved()).toBe('gamma gamma\n')

  const chained = documentApi('alpha\n')
  await replaceInDoc(chained.api, {
    ref: 'document-123456789012345',
    pairs: [
      { old: 'alpha', new: 'beta' },
      { old: 'beta', new: 'gamma' }
    ]
  })
  expect(chained.saved()).toBe('gamma\n')

  const unicode = documentApi('İ ALPHA beta\n')
  await replaceInDoc(unicode.api, {
    ref: 'document-123456789012345',
    pairs: [
      { old: 'alpha ', new: '' },
      { old: 'beta', new: 'two' }
    ]
  })
  expect(unicode.saved()).toBe('İ two\n')

  const partOfLetter = documentApi(['YENİ\n', 'yeni\n', 'foo\n'])
  await replaceInDoc(partOfLetter.api, {
    ref: 'document-123456789012345',
    pairs: [
      { old: 'yeni', new: 'eski' },
      { old: 'foo', new: 'bar' }
    ],
    all: true
  })
  expect(partOfLetter.saved()).toBe('YENİ\neski\nbar\n')
})

it('checks every suggested pair against the original text', async () => {
  const independent = documentApi('alpha beta\n')
  await expect(
    replaceInDoc(independent.api, {
      ref: 'document-123456789012345',
      pairs: [
        { old: 'alpha', new: 'beta' },
        { old: 'beta', new: 'gamma' }
      ],
      suggest: true
    })
  ).resolves.toMatchObject({ done: expect.stringContaining('Suggested') })

  const chained = documentApi('alpha\n')
  await expect(
    replaceInDoc(chained.api, {
      ref: 'document-123456789012345',
      pairs: [
        { old: 'alpha', new: 'beta' },
        { old: 'beta', new: 'gamma' }
      ],
      suggest: true
    })
  ).rejects.toThrow('Nothing changed.')
  expect(chained.saved()).toBe('alpha\n')
})

it('bounds the combined preview before expanding multiple document paragraphs', async () => {
  const original = [`${'a'.repeat(1_001)}\n`, `${'a'.repeat(1_001)} z\n`]
  const document = documentApi(original)
  await expect(
    replaceInDoc(document.api, {
      ref: 'document-123456789012345',
      pairs: [
        { old: 'a', new: 'a'.repeat(1_000) },
        { old: 'z', new: 'done' }
      ],
      all: true
    })
  ).rejects.toThrow('Nothing changed.')
  expect(document.saved()).toBe(original.join(''))
})

it('scopes replace preview and replaceAllText requests to the tab named in the link', async () => {
  const sent: unknown[] = []
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  const api: GoogleApi = {
    email: 'writer@example.com',
    get: unexpected,
    bytes: unexpected,
    find: async (_service, _url, read) =>
      read({
        documentId: 'document-123456789012345',
        revisionId: 'rev-1',
        tabs: [
          {
            tabProperties: { tabId: 't.tab1', title: 'First' },
            documentTab: {
              body: {
                content: [
                  {
                    paragraph: {
                      elements: [{ startIndex: 1, textRun: { content: 'shared value\n' } }]
                    }
                  }
                ]
              }
            }
          },
          {
            tabProperties: { tabId: 't.tab2', title: 'Second' },
            documentTab: {
              body: {
                content: [
                  {
                    paragraph: {
                      elements: [{ startIndex: 1, textRun: { content: 'shared value\n' } }]
                    }
                  }
                ]
              }
            }
          }
        ]
      }),
    send: async (_service, request, read) => {
      sent.push(request.json)
      return read({ replies: [{ replaceAllText: { occurrencesChanged: 1 } }] })!
    }
  }
  const tabUrl = 'https://docs.google.com/document/d/document-123456789012345/edit?tab=t.tab2'
  await replaceInDoc(api, { ref: tabUrl, pairs: [{ old: 'shared value', new: 'updated' }] })
  expect(sent).toEqual([
    {
      requests: [
        {
          replaceAllText: {
            containsText: { text: 'shared value', matchCase: false },
            replaceText: 'updated',
            tabsCriteria: { tabIds: ['t.tab2'] }
          }
        }
      ],
      writeControl: { requiredRevisionId: 'rev-1' }
    }
  ])

  const missingTabUrl =
    'https://docs.google.com/document/d/document-123456789012345/edit?tab=t.missing'
  await expect(
    replaceInDoc(api, { ref: missingTabUrl, pairs: [{ old: 'shared value', new: 'updated' }] })
  ).rejects.toThrow('No tab t.missing in this doc.')
  expect(sent).toHaveLength(1)
})
