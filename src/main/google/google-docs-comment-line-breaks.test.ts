import { describe, expect, it } from 'vitest'
import type { GoogleApi } from './google-api-client'
import { commentOnDoc } from './google-docs'
import { DocumentSchema, renderDocument } from './google-docs-text'

type SentWrite = {
  service: string
  method: string
  url: string
  json: unknown
}

function paragraph(content: string, startIndex: number) {
  return { paragraph: { elements: [{ startIndex, textRun: { content } }] } }
}

function row(...cells: { content: string; startIndex: number }[][]) {
  return {
    tableCells: cells.map((paragraphs) => ({
      content: paragraphs.map(({ content, startIndex }) => paragraph(content, startIndex))
    }))
  }
}

function mockDocsApi(doc: unknown) {
  const writes: SentWrite[] = []
  const unexpected = () => Promise.reject(new Error('Unexpected Google call'))
  const api: GoogleApi = {
    email: 'writer@example.com',
    get: unexpected,
    bytes: unexpected,
    send: async (service, write, read) => {
      writes.push({ service, method: write.method, url: write.url, json: write.json })
      const parsed = read({ commentUpdateState: 'ALL_SAVED' })
      if (parsed === null) {
        throw new Error('Unexpected mock response shape')
      }
      return parsed
    },
    find: async (_service, _url, read) => read(doc)
  }
  return { api, writes }
}

const DOC_ID = 'launch-plan-1234567890'

describe('commentOnDoc multi-line and overlapping quotes', () => {
  it('anchors a comment copied across a paragraph soft line break (Shift+Enter)', async () => {
    const doc = {
      documentId: DOC_ID,
      revisionId: 'rev-1',
      tabs: [
        {
          tabProperties: { tabId: 'tab-1', title: 'Plan' },
          documentTab: {
            body: {
              content: [paragraph('Launch\u000bplan\n', 1)]
            }
          }
        }
      ]
    }
    expect(renderDocument(DocumentSchema.parse(doc)).text).toBe('Launch\nplan')

    for (const quote of ['Launch\nplan', 'Launch\r\nplan']) {
      const { api, writes } = mockDocsApi(doc)
      await expect(
        commentOnDoc(api, { ref: DOC_ID, on: quote, text: 'Needs a target date' })
      ).resolves.toMatchObject({ done: 'Commented on the quoted text' })
      expect(writes).toHaveLength(1)
      expect(writes[0]?.json).toMatchObject({
        requests: [
          {
            insertComment: {
              content: 'Needs a target date',
              range: { startIndex: 1, endIndex: 12, tabId: 'tab-1' }
            }
          }
        ]
      })
    }
  })

  it('anchors a comment copied across consecutive body paragraphs and blank lines', async () => {
    const doc = {
      documentId: DOC_ID,
      body: {
        content: [
          paragraph('First line.\n', 1),
          paragraph('Second line.\n', 13),
          paragraph('\n', 26),
          paragraph('Third line.\n', 27)
        ]
      }
    }
    expect(renderDocument(DocumentSchema.parse(doc)).text).toBe(
      'First line.\nSecond line.\n\nThird line.'
    )

    const acrossTwo = mockDocsApi(doc)
    await commentOnDoc(acrossTwo.api, {
      ref: DOC_ID,
      on: 'First line.\nSecond line.',
      text: 'Combine these'
    })
    expect(acrossTwo.writes[0]?.json).toMatchObject({
      requests: [{ insertComment: { range: { startIndex: 1, endIndex: 25 } } }]
    })

    const acrossBlank = mockDocsApi(doc)
    await commentOnDoc(acrossBlank.api, {
      ref: DOC_ID,
      on: 'Second line.\n\nThird line.',
      text: 'Check spacing'
    })
    expect(acrossBlank.writes[0]?.json).toMatchObject({
      requests: [{ insertComment: { range: { startIndex: 13, endIndex: 38 } } }]
    })
  })

  const table = {
    table: {
      tableRows: [
        row(
          [
            { content: 'Line 1\n', startIndex: 20 },
            { content: 'Line 2\n', startIndex: 27 }
          ],
          [{ content: 'Line 3\n', startIndex: 35 }]
        )
      ]
    }
  }

  it('anchors space-joined paragraphs within one cell but never across cells', async () => {
    const doc = { documentId: DOC_ID, body: { content: [table] } }
    expect(renderDocument(DocumentSchema.parse(doc)).text).toContain('| Line 1 Line 2 | Line 3 |')

    const { api, writes } = mockDocsApi(doc)
    await expect(
      commentOnDoc(api, { ref: DOC_ID, on: 'Line 2 Line 3', text: 'No' })
    ).rejects.toThrow("isn't in the doc")
    await commentOnDoc(api, { ref: DOC_ID, on: 'Line 1 Line 2', text: 'Combine these' })
    expect(writes[0]?.json).toMatchObject({
      requests: [{ insertComment: { range: { startIndex: 20, endIndex: 33 } } }]
    })
  })

  it('anchors a copied escape to the raw pipe in a cell, ignoring unescaped body prose', async () => {
    const doc = {
      documentId: DOC_ID,
      body: {
        content: [
          paragraph('Build | Deploy\n', 1),
          { table: { tableRows: [row([{ content: '🚀 Build | Deploy\n', startIndex: 20 }])] } }
        ]
      }
    }
    expect(renderDocument(DocumentSchema.parse(doc)).text).toContain('| 🚀 Build \\| Deploy |')

    const { api, writes } = mockDocsApi(doc)
    await commentOnDoc(api, { ref: DOC_ID, on: 'Build \\| Deploy', text: 'Check order' })
    expect(writes[0]?.json).toMatchObject({
      requests: [{ insertComment: { range: { startIndex: 23, endIndex: 37 } } }]
    })
  })

  it('anchors an escaped pipe across cell paragraphs at the original UTF-16 offsets', async () => {
    const cell = row([
      { content: '🚀 Build | Deploy\n', startIndex: 20 },
      { content: 'now\n', startIndex: 38 }
    ])
    const doc = { documentId: DOC_ID, body: { content: [{ table: { tableRows: [cell] } }] } }
    expect(renderDocument(DocumentSchema.parse(doc)).text).toContain('| 🚀 Build \\| Deploy now |')

    const { api, writes } = mockDocsApi(doc)
    await commentOnDoc(api, { ref: DOC_ID, on: 'Build \\| Deploy now', text: 'Check order' })
    expect(writes[0]?.json).toMatchObject({
      requests: [{ insertComment: { range: { startIndex: 23, endIndex: 41 } } }]
    })
  })

  it('refuses an escaped pipe quote matching both single- and multi-paragraph cells', async () => {
    const cells = row(
      [{ content: 'Build | Deploy now\n', startIndex: 20 }],
      [
        { content: 'Build | Deploy\n', startIndex: 40 },
        { content: 'now\n', startIndex: 55 }
      ]
    )
    const doc = { documentId: DOC_ID, body: { content: [{ table: { tableRows: [cells] } }] } }
    expect(renderDocument(DocumentSchema.parse(doc)).text).toContain(
      '| Build \\| Deploy now | Build \\| Deploy now |'
    )

    const { api, writes } = mockDocsApi(doc)
    await expect(
      commentOnDoc(api, { ref: DOC_ID, on: 'Build \\| Deploy now', text: 'Which one?' })
    ).rejects.toThrow('is in the doc 2 times')
    expect(writes).toHaveLength(0)
  })

  it('keeps a literal backslash before a pipe in both raw and rendered cell quotes', async () => {
    const cell = row([{ content: 'Build \\| Deploy\u000bnow\n', startIndex: 20 }])
    const doc = { documentId: DOC_ID, body: { content: [{ table: { tableRows: [cell] } }] } }
    for (const on of ['Build \\| Deploy<br>now', 'Build \\\\| Deploy<br>now']) {
      const { api, writes } = mockDocsApi(doc)
      await commentOnDoc(api, { ref: DOC_ID, on, text: 'Check order' })
      expect(writes[0]?.json).toMatchObject({
        requests: [{ insertComment: { range: { startIndex: 20, endIndex: 39 } } }]
      })
    }
  })

  it('anchors a leading literal backslash-pipe without counting its pipe twice', async () => {
    const cell = row([{ content: '\\| Deploy\n', startIndex: 20 }])
    const { api, writes } = mockDocsApi({
      documentId: DOC_ID,
      body: { content: [{ table: { tableRows: [cell] } }] }
    })
    await commentOnDoc(api, { ref: DOC_ID, on: '\\| Deploy', text: 'Check order' })
    expect(writes[0]?.json).toMatchObject({
      requests: [{ insertComment: { range: { startIndex: 20, endIndex: 29 } } }]
    })
  })

  it('counts a literal backslash-pipe and an independent pipe in the same cell', async () => {
    const cell = row([{ content: '\\| Deploy\u000bnow and | Deploy\u000bnow\n', startIndex: 20 }])
    const { api, writes } = mockDocsApi({
      documentId: DOC_ID,
      body: { content: [{ table: { tableRows: [cell] } }] }
    })
    await expect(
      commentOnDoc(api, { ref: DOC_ID, on: '\\| Deploy<br>now', text: 'Which one?' })
    ).rejects.toThrow('is in the doc 2 times')
    expect(writes).toHaveLength(0)
  })

  it('refuses a quote matching both a literal backslash-pipe and a rendered pipe', async () => {
    const cells = row(
      [{ content: 'Build \\| Deploy\n', startIndex: 20 }],
      [{ content: 'Build | Deploy\n', startIndex: 40 }]
    )
    const { api, writes } = mockDocsApi({
      documentId: DOC_ID,
      body: { content: [{ table: { tableRows: [cells] } }] }
    })
    await expect(
      commentOnDoc(api, { ref: DOC_ID, on: 'Build \\| Deploy', text: 'Which one?' })
    ).rejects.toThrow('is in the doc 2 times')
    expect(writes).toHaveLength(0)
  })

  it('refuses a quote found in both body prose and consecutive cell paragraphs', async () => {
    const { api, writes } = mockDocsApi({
      documentId: DOC_ID,
      body: { content: [paragraph('Line 1 Line 2\n', 1), table] }
    })
    await expect(
      commentOnDoc(api, { ref: DOC_ID, on: 'Line 1 Line 2', text: 'Which one?' })
    ).rejects.toThrow('is in the doc 2 times')
    expect(writes).toHaveLength(0)
  })

  it('refuses a multi-line quote that matches both a soft line break and consecutive paragraphs', async () => {
    const doc = {
      documentId: DOC_ID,
      body: {
        content: [
          paragraph('Launch\n', 1),
          paragraph('plan\n', 8),
          paragraph('Launch\u000bplan\n', 13)
        ]
      }
    }
    expect(renderDocument(DocumentSchema.parse(doc)).text).toBe('Launch\nplan\nLaunch\nplan')

    const { api, writes } = mockDocsApi(doc)
    await expect(
      commentOnDoc(api, { ref: DOC_ID, on: 'Launch\nplan', text: 'Which one?' })
    ).rejects.toThrow('is in the doc 2 times')
    expect(writes).toHaveLength(0)
  })

  it('refuses a blank-line quote when a longer gap elsewhere reads the same', async () => {
    const doc = {
      documentId: DOC_ID,
      body: {
        content: [
          paragraph('A\n', 1),
          paragraph('\n', 3),
          paragraph('B\n', 4),
          paragraph('A\n', 6),
          paragraph('\n', 8),
          paragraph('\n', 9),
          paragraph('B\n', 10)
        ]
      }
    }
    expect(renderDocument(DocumentSchema.parse(doc)).text).toBe('A\n\nB\nA\n\nB')

    const { api, writes } = mockDocsApi(doc)
    await expect(
      commentOnDoc(api, { ref: DOC_ID, on: 'A\n\nB', text: 'Which one?' })
    ).rejects.toThrow('is in the doc 2 times')
    expect(writes).toHaveLength(0)

    await commentOnDoc(api, { ref: DOC_ID, on: 'B\nA\n\nB', text: 'This one' })
    expect(writes[0]?.json).toMatchObject({
      requests: [{ insertComment: { range: { startIndex: 4, endIndex: 11 } } }]
    })
  })

  it('refuses overlapping repeated quotes across line breaks', async () => {
    const softBreaks = mockDocsApi({
      documentId: DOC_ID,
      body: { content: [paragraph('A\u000bA\u000bA\n', 1)] }
    })
    await expect(
      commentOnDoc(softBreaks.api, { ref: DOC_ID, on: 'A\nA', text: 'Unclear' })
    ).rejects.toThrow('is in the doc 2 times')

    const consecutive = mockDocsApi({
      documentId: DOC_ID,
      body: { content: [paragraph('A\n', 1), paragraph('A\n', 3), paragraph('A\n', 5)] }
    })
    await expect(
      commentOnDoc(consecutive.api, { ref: DOC_ID, on: 'A\nA', text: 'Unclear' })
    ).rejects.toThrow('is in the doc 2 times')
  })

  it('refuses overlapping repeated quotes in literal text and table cells', async () => {
    const literalBr = mockDocsApi({
      documentId: DOC_ID,
      body: {
        content: [{ table: { tableRows: [row([{ content: 'A<br>A<br>A\n', startIndex: 1 }])] } }]
      }
    })
    await expect(
      commentOnDoc(literalBr.api, { ref: DOC_ID, on: 'A<br>A', text: 'Unclear' })
    ).rejects.toThrow('is in the doc 2 times')

    const literalRepeat = mockDocsApi({
      documentId: DOC_ID,
      body: { content: [paragraph('repeat repeat repeat\n', 1)] }
    })
    await expect(
      commentOnDoc(literalRepeat.api, { ref: DOC_ID, on: 'repeat repeat', text: 'Unclear' })
    ).rejects.toThrow('is in the doc 2 times')
  })

  it('ignores matching multi-line text in headers and footers when anchoring a body comment', async () => {
    const doc = {
      documentId: DOC_ID,
      tabs: [
        {
          tabProperties: { tabId: 'tab-1', title: 'Plan' },
          documentTab: {
            headers: { h1: { content: [paragraph('Launch\u000bplan\n', 1)] } },
            footers: { f1: { content: [paragraph('Launch\n', 1), paragraph('plan\n', 8)] } },
            body: { content: [paragraph('Launch\u000bplan\n', 10)] }
          }
        }
      ]
    }
    const { api, writes } = mockDocsApi(doc)
    await commentOnDoc(api, { ref: DOC_ID, on: 'Launch\nplan', text: 'Body only' })
    expect(writes[0]?.json).toMatchObject({
      requests: [{ insertComment: { range: { startIndex: 10, endIndex: 21, tabId: 'tab-1' } } }]
    })
  })

  it('does not cross tables, inline objects, tab boundaries, or mix table-cell break syntax', async () => {
    const acrossTable = mockDocsApi({
      documentId: DOC_ID,
      body: {
        content: [
          paragraph('Before\n', 1),
          { table: { tableRows: [row([{ content: 'Cell\n', startIndex: 10 }])] } },
          paragraph('After\n', 20)
        ]
      }
    })
    await expect(
      commentOnDoc(acrossTable.api, { ref: DOC_ID, on: 'Before\nAfter', text: 'No' })
    ).rejects.toThrow("isn't in the doc")

    const acrossObject = mockDocsApi({
      documentId: DOC_ID,
      body: {
        content: [
          {
            paragraph: {
              elements: [
                { startIndex: 1, textRun: { content: 'Owner ' } },
                { startIndex: 7, person: { personProperties: { email: 'ada@example.org' } } },
                { startIndex: 8, textRun: { content: '\n' } }
              ]
            }
          },
          paragraph('Next\n', 9)
        ]
      }
    })
    await expect(
      commentOnDoc(acrossObject.api, { ref: DOC_ID, on: 'Owner \nNext', text: 'No' })
    ).rejects.toThrow("isn't in the doc")

    const acrossTabs = mockDocsApi({
      documentId: DOC_ID,
      tabs: [
        {
          tabProperties: { tabId: 'tab-1', title: 'One' },
          documentTab: { body: { content: [paragraph('Launch\n', 1)] } }
        },
        {
          tabProperties: { tabId: 'tab-2', title: 'Two' },
          documentTab: { body: { content: [paragraph('plan\n', 1)] } }
        }
      ]
    })
    await expect(
      commentOnDoc(acrossTabs.api, { ref: DOC_ID, on: 'Launch\nplan', text: 'No' })
    ).rejects.toThrow("isn't in the doc")

    const cellBreaks = {
      documentId: DOC_ID,
      body: {
        content: [
          paragraph('Launch\u000bplan\n', 1),
          {
            table: {
              tableRows: [
                row(
                  [{ content: 'Invite 20 teams\u000bCollect feedback\n', startIndex: 20 }],
                  [
                    { content: 'Line 1\n', startIndex: 60 },
                    { content: 'Line 2\n', startIndex: 67 }
                  ]
                )
              ]
            }
          }
        ]
      }
    }
    await expect(
      commentOnDoc(mockDocsApi(cellBreaks).api, {
        ref: DOC_ID,
        on: 'Invite 20 teams\nCollect feedback',
        text: 'No'
      })
    ).rejects.toThrow("isn't in the doc")
    await expect(
      commentOnDoc(mockDocsApi(cellBreaks).api, { ref: DOC_ID, on: 'Launch<br>plan', text: 'No' })
    ).rejects.toThrow("isn't in the doc")
    await expect(
      commentOnDoc(mockDocsApi(cellBreaks).api, { ref: DOC_ID, on: 'Line 1\nLine 2', text: 'No' })
    ).rejects.toThrow("isn't in the doc")

    const cellBrOk = mockDocsApi(cellBreaks)
    await commentOnDoc(cellBrOk.api, {
      ref: DOC_ID,
      on: 'Invite 20 teams<br>Collect feedback',
      text: 'Works'
    })
    expect(cellBrOk.writes[0]?.json).toMatchObject({
      requests: [{ insertComment: { range: { startIndex: 20, endIndex: 52 } } }]
    })
  })
})
