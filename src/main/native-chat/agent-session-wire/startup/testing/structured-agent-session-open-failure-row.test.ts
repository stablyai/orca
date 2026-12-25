import { describe, expect, it, vi } from 'vitest'
import { agentSessionFailureFact } from '../../../../../shared/agent-session/failures/agent-session-failure'
import type { StructuredAgentSessionHostSession } from '../../host/structured-agent-session-host-types'
import { recordStructuredAgentSessionOpenFailure } from '../structured-agent-session-start-failure-row'

/** A chat journal whose queued-send read answers as given, recording each settled row. */
function journal(firstQueued: () => Promise<{ submission?: { clientMessageId: string } }>) {
  const settleStartFailure = vi.fn(async (_row: Record<string, unknown>) => {})
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: recording an open failure reads only the first queued send and settles one row.
  const session = {
    journal: { reads: { input: firstQueued }, settleStartFailure }
  } as unknown as Pick<StructuredAgentSessionHostSession, 'journal' | 'restartSelection'>
  return { session, settleStartFailure }
}

const failed = { generation: 'start-1', fence: 3 }
const cause = { failure: agentSessionFailureFact('notSignedIn', { account: 'managed' }) }

describe('a direct attach’s failed open row', () => {
  it('settles the oldest queued send with the open’s failure', async () => {
    const chat = journal(async () => ({ submission: { clientMessageId: 'message-1' } }))
    chat.session.restartSelection = { messageId: 'message-1', current: () => true }
    await recordStructuredAgentSessionOpenFailure(chat.session, failed, cause, () => ({}))
    expect(chat.session.restartSelection).toBeUndefined()
    expect(chat.settleStartFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        startKey: 'start-1',
        clientMessageId: 'message-1',
        fence: 3,
        rejection: expect.objectContaining({ kind: 'notSignedIn' })
      })
    )
  })

  it('rejects, never throws, when the queued read or the wording fails, so its caller goes on', async () => {
    const unreadable = journal(() => Promise.reject(new Error('journal closed')))
    const recorded = recordStructuredAgentSessionOpenFailure(
      unreadable.session,
      failed,
      cause,
      () => ({})
    )
    await expect(recorded).rejects.toThrow('journal closed')
    expect(unreadable.settleStartFailure).not.toHaveBeenCalled()

    const unworded = journal(async () => ({}))
    const worded = () => {
      throw new Error('record missing')
    }
    await expect(
      recordStructuredAgentSessionOpenFailure(unworded.session, failed, cause, worded)
    ).rejects.toThrow('record missing')
    expect(unworded.settleStartFailure).not.toHaveBeenCalled()
  })
})
