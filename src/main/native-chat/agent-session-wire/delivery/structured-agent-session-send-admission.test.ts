// A send whose caller withdrew it while the journal was busy must not be admitted, and the caller's
// own error must come back, not a journal write failure.
import { describe, expect, it } from 'vitest'
import { admitStructuredAgentSessionSend } from './structured-agent-session-send-admission'

type Context = Parameters<typeof admitStructuredAgentSessionSend>[0]
type SendContext = Parameters<typeof admitStructuredAgentSessionSend>[1]

describe('send admission', () => {
  it('refuses inside the admission write when the caller withdrew the send', async () => {
    const committed: unknown[] = []
    const withdrawn = new Error('withdrawn')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission reads only these; the write runs its preparation before committing, as the SQL journal does
    const ctx = {
      sessionId: 's1',
      logger: { warn: () => {} },
      fence: 1,
      agent: 'claude',
      agents: { definition: () => undefined },
      journal: {
        write: async (operation: unknown, prepare: () => unknown) => {
          await prepare()
          committed.push(operation)
          return { value: { kind: 'admitted', value: { clientMessageId: 'm1' } } }
        }
      }
    } as unknown as SendContext
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: preparation past the caller's check reads the live session, which this chat no longer has
    const context = { deps: { store: {} }, sessions: new Map() } as unknown as Context

    await expect(
      admitStructuredAgentSessionSend(context, ctx, {
        envelope: { clientOperationId: 'm1' },
        body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Check' }] },
        admitting: () => {
          throw withdrawn
        }
      })
    ).rejects.toBe(withdrawn)
    expect(committed).toEqual([])
  })
})
