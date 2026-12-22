import { describe, expect, it, vi } from 'vitest'
import { AgentSessionJournalError } from '../../agent-session-journal/writing/journal-write-guards'
import type { JournalStopFailedOn } from '../../agent-session-journal/queued-messages/queued-message-pause-marks'
import { structuredAgentSessionStopNoteIdentity } from '../../../../shared/agent-session/view/structured-agent-session-stop-note-identity'
import { endStoppedStructuredAgentSession } from './structured-agent-session-stop-wind-down'

describe('endStoppedStructuredAgentSession recovery read failure (#77923)', () => {
  it('assigns openedAfter failedOn and writes cancelUnconfirmed when stopChild and readWork both throw', async () => {
    const stopError = new Error('child stop timed out')
    const readError = new AgentSessionJournalError(
      'journal_position_diverged',
      'memory cursor diverged from database'
    )
    const onError = vi.fn()
    const settled = vi.fn<(failedOn?: JournalStopFailedOn) => void>()
    const appendLifecycleBatch = vi.fn(async () => ({ epoch: 'epoch-1', sequence: 43 }))
    const appendItem = vi.fn(async () => ({
      cursor: { epoch: 'epoch-1', sequence: 44 },
      itemId: 'item-1',
      revision: 1
    }))

    await endStoppedStructuredAgentSession(
      {
        sessionId: 'chat-77923-stop',
        fence: 3,
        adapter: {},
        journal: {
          cursor: () => ({ epoch: 'epoch-1', sequence: 42 }),
          appendLifecycleBatch,
          appendItem,
          reads: {
            item: vi.fn(async () => null)
          }
        },
        readWork: async () => {
          throw readError
        }
      },
      {
        operationId: 'op-1',
        waitsForProvider: false,
        stoppedAt: 1_000,
        stopNote: structuredAgentSessionStopNoteIdentity('op-1'),
        outcome: {
          errors: [],
          pause: 'acknowledged',
          interrupt: 'accepted',
          root: 'exited',
          workload: 'exited'
        },
        settled
      },
      async () => {
        throw stopError
      },
      onError
    )

    expect(onError).toHaveBeenNthCalledWith(1, stopError)
    expect(onError).toHaveBeenNthCalledWith(2, readError)
    expect(settled).toHaveBeenCalledTimes(1)
    expect(settled).toHaveBeenCalledWith({ openedAfter: 42 })
    expect(appendLifecycleBatch).toHaveBeenCalledTimes(1)
    expect(appendLifecycleBatch).toHaveBeenCalledWith(
      expect.objectContaining({
        settlementId: 'stop-outcome:op-1',
        fence: 3,
        mutations: expect.arrayContaining([
          expect.objectContaining({
            kind: 'item',
            body: expect.objectContaining({
              kind: 'status',
              tone: 'warning'
            })
          })
        ])
      })
    )
  })
})
