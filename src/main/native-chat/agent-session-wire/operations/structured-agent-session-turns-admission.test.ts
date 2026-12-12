// A create's opening message is recorded only while its caller is still approved: the approval is
// asked again after the submission read, synchronously right before the admission write, and the
// caller's own error comes back rather than a journal write failure.
import { describe, expect, it } from 'vitest'
import type { AgentJournalSubmission } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import { performSend, type AgentSessionTurnContext } from './structured-agent-session-turns'

const message = {
  clientMessageId: 'm1',
  payloadFingerprint: 'f1',
  body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'Check' }] }
} satisfies Parameters<typeof performSend>[1]

const revoked = new Error('plugin_approval_revoked')

/** A journal that records each message it is given, and the caller's standing approval. */
function sendContext(options: {
  approved: () => boolean
  /** An older submission of this message: a send replays it. */
  existing?: AgentJournalSubmission
}) {
  const recorded: AgentJournalSubmission[] = []
  let approved = true
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a send reads its submission, then records it or asks no more of the journal.
  const ctx = {
    sessionId: 's1',
    fence: 1,
    agent: 'claude',
    logger: { warn: () => {} },
    agents: { definition: () => undefined },
    resolvedBy: 'caller-1',
    persistOptions: async () => {},
    publish: () => {},
    now: () => 1,
    journal: {
      reads: {
        submission: async () => options.existing ?? recorded[0]
      },
      holdSending: () => () => {},
      appendSubmission: async (submission: AgentJournalSubmission) => {
        recorded.push(submission)
        return submission
      }
    },
    beforeAdmissionWrite: () => {
      if (!approved || !options.approved()) {
        throw revoked
      }
    }
  } as unknown as AgentSessionTurnContext
  return {
    ctx,
    recorded,
    /** Approval ends while the journal is busy, as it can between a send's read and its write. */
    endApproval: () => {
      approved = false
    }
  }
}

describe('opening message admission', () => {
  it('records the message while its caller stays approved', async () => {
    const { ctx, recorded } = sendContext({ approved: () => true })

    const sent = await performSend(ctx, message)

    expect(sent.ok).toBe(true)
    expect(recorded).toHaveLength(1)
  })

  it('refuses right before the admission write once its caller is refused', async () => {
    const { ctx, recorded } = sendContext({ approved: () => false })

    await expect(performSend(ctx, message)).rejects.toBe(revoked)
    expect(recorded).toEqual([])
  })

  it('asks again after the submission read, not only before it', async () => {
    const { ctx, recorded, endApproval } = sendContext({ approved: () => true })

    // What the read itself may learn: the caller's approval ended during it.
    ctx.journal.reads.submission = async () => {
      endApproval()
      return recorded[0]
    }

    await expect(performSend(ctx, message)).rejects.toBe(revoked)
    expect(recorded).toEqual([])
  })

  it('replays an existing submission without asking again', async () => {
    const existing = {
      clientMessageId: 'm1',
      fence: 1,
      payloadFingerprint: 'f1',
      dispatchState: 'pending',
      providerItemId: null,
      reason: null,
      submittedAt: 1,
      resolvedAt: null
    } satisfies AgentJournalSubmission
    const { ctx, recorded } = sendContext({ approved: () => false, existing })

    const sent = await performSend(ctx, message)

    expect(sent).toEqual({ ok: true, value: { clientMessageId: 'm1', submission: existing } })
    expect(recorded).toEqual([])
  })
})
