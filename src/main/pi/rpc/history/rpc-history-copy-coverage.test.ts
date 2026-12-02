import { describe, expect, it, vi } from 'vitest'
import type { StructuredAgentSessionHistoryJournal } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import { readPiHistoryJournalView } from './rpc-history-journal-view'
import { catchUpPiSession } from './rpc-history-catch-up'

function makeFakeJournal(options: {
  sessionFile: string
  coveredIds: string[]
  items?: { itemId: string; sequence: number; body: Record<string, unknown> }[]
}): StructuredAgentSessionHistoryJournal {
  const cursor = { epoch: 'epoch-1', sequence: 5 }
  const handle = { kind: 'opaque' as const, agent: 'pi', value: options.sessionFile }
  return {
    cursor: () => cursor,
    readInOrder: <T>(run: () => Promise<T>) => run(),
    reads: {
      cursor: async () => cursor,
      physicalCursor: async () => cursor,
      hasItems: async () => true,
      input: async () => ({ submissions: [], latestReceiptSequence: 0 }),
      historyOrigin: async () => ({
        providerHandle: handle,
        raw: {
          version: 1,
          kind: 'native_copy',
          providerHandle: handle,
          unit: 'pi-entry',
          agent: 'pi',
          ids: options.coveredIds
        }
      }),
      visitItems: async (_filter, visit) => {
        for (const item of options.items ?? []) {
          visit(item.itemId, item.sequence, item.body as never)
        }
      },
      historyItems: async () => []
    }
  } as unknown as StructuredAgentSessionHistoryJournal
}

describe('Pi history catch-up native copy coverage', () => {
  it('merges pi-entry historyOrigin IDs into accounted entries', async () => {
    const childFile = '/tmp/pi/2026-12-02T10-00-00-000Z_22222222-2222-4222-8222-222222222222.jsonl'
    const journal = makeFakeJournal({
      sessionFile: childFile,
      coveredIds: ['u1', 'a1', 'info1'],
      items: [
        {
          itemId: 'legacy:pi:/tmp/pi/parent.jsonl:u1',
          sequence: 1,
          body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hi' }] }
        }
      ]
    })

    const view = await readPiHistoryJournalView(journal, new Set([childFile]), childFile)
    expect([...view.accounted].sort()).toEqual(['a1', 'info1', 'u1'])
  })

  it('ignores pi-entry coverage from a different session file', async () => {
    const childFile = '/tmp/pi/2026-12-02T10-00-00-000Z_22222222-2222-4222-8222-222222222222.jsonl'
    const otherFile = '/tmp/pi/2026-12-02T10-00-00-000Z_99999999-9999-4999-8999-999999999999.jsonl'
    const journal = makeFakeJournal({
      sessionFile: otherFile,
      coveredIds: ['u1', 'a1']
    })

    const view = await readPiHistoryJournalView(journal, new Set([childFile]), childFile)
    expect([...view.accounted]).toEqual([])
  })

  it('skips re-importing inherited entries on first open of a forked Pi chat', async () => {
    const childFile = '/tmp/pi/2026-12-02T10-00-00-000Z_33333333-3333-4333-8333-333333333333.jsonl'
    const journal = makeFakeJournal({
      sessionFile: childFile,
      coveredIds: ['u1', 'a1']
    })
    const tryAppendTransition = vi.fn()
    const sink = {
      journalHistory: () => journal,
      tryAppendTransition
    } as unknown as StructuredAgentSessionEventSink

    const result = await catchUpPiSession({
      connection: {
        request: async () => ({
          leafId: 'a1',
          entries: [
            { id: 'u1', parentId: null, type: 'message', message: { role: 'user', content: 'hi' } },
            {
              id: 'a1',
              parentId: 'u1',
              type: 'message',
              message: { role: 'assistant', content: [{ type: 'text', text: 'yo' }] }
            }
          ]
        })
      },
      sessionId: 'child-chat-1',
      sessionFile: childFile,
      lineage: new Set([childFile]),
      claim: null,
      sink,
      signal: new AbortController().signal,
      assertCurrent: () => {},
      logger: { warn: () => {}, error: () => {} }
    })

    expect(tryAppendTransition).not.toHaveBeenCalled()
    expect(result).toEqual({
      claim: { entry: 'a1', epoch: 'epoch-1', sequence: 5 },
      current: true
    })
  })
})
