import { describe, expect, it } from 'vitest'
import type { AgentJournalSubmission } from '../../shared/agent-session/journal/agent-session-journal-types'
import { botKickoffFingerprint, kickoffNeedsRetry } from './bot-kickoff-retry'

const CHAT = 'chat-1'

function refusedKickoff(kind: string): AgentJournalSubmission {
  const fingerprint = botKickoffFingerprint(CHAT)
  return {
    clientMessageId: fingerprint,
    fence: 1,
    payloadFingerprint: fingerprint,
    dispatchState: 'rejected',
    providerItemId: null,
    reason: 'Claude stopped before it finished starting.',
    rejection: { kind },
    submittedAt: 1,
    resolvedAt: 2
  }
}

describe('a new bot whose kickoff its Command setting refused', () => {
  it('waits for the owner to reset or change it and choose Try again', () => {
    const refused = { items: [], submissions: [refusedKickoff('agentCommandNotRunnable')] }
    // Reopening the page would run the same Command again, or resend before the owner asked.
    expect(kickoffNeedsRetry(CHAT, refused)).toBe(false)
    expect(kickoffNeedsRetry(CHAT, refused, true)).toBe(true)
    // Any other refused start still gets its one resend on reopen.
    expect(
      kickoffNeedsRetry(CHAT, { items: [], submissions: [refusedKickoff('providerStartFailed')] })
    ).toBe(true)
  })
})
