import { describe, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../../../../../../shared/agent-session/journal/agent-session-journal-item-key'
import type { AgentJournalSubmission } from '../../../../../../../shared/agent-session/journal/agent-session-journal-types'
import { structuredAgentSessionDeliveryNotices } from './structured-agent-session-delivery-notices'

const refused = (
  clientMessageId: string,
  extra: Partial<AgentJournalSubmission> = {}
): AgentJournalSubmission => ({
  clientMessageId,
  fence: 1,
  payloadFingerprint: `fingerprint-${clientMessageId}`,
  dispatchState: 'rejected',
  providerItemId: null,
  reason: null,
  rejection: { kind: 'conversationOpenElsewhere' },
  submittedAt: 1,
  resolvedAt: 2,
  ...extra
})

const retry = async (): Promise<boolean> => true
const key = agentJournalSubmissionKey

function notices(
  submissions: AgentJournalSubmission[],
  options: { mail?: string[]; retry?: () => Promise<boolean> } = {}
) {
  return structuredAgentSessionDeliveryNotices({
    pending: [],
    submissions,
    agentName: 'Codex',
    startFailures: [],
    mailItemIds: new Set((options.mail ?? []).map(key)),
    ...(options.retry ? { retryBlockedMail: options.retry } : {})
  })
}

describe('the blocked mail line', () => {
  it('offers Retry only on pre-handover mail refused for an open conversation, on a host that has it', () => {
    const shown = notices([refused('mail')], { mail: ['mail'], retry })
    expect(shown.get(key('mail'))).toMatchObject({
      waiting: true,
      blockedMail: { key: 'fingerprint-mail', retry }
    })

    const typed = notices([refused('typed')], { retry })
    expect(typed.get(key('typed'))?.blockedMail).toBeUndefined()

    const olderHost = notices([refused('mail')], { mail: ['mail'] })
    expect(olderHost.get(key('mail'))?.blockedMail).toBeUndefined()

    const handedOver = notices([refused('mail', { handedOverAt: 1 })], { mail: ['mail'], retry })
    expect(handedOver.get(key('mail'))?.blockedMail).toBeUndefined()

    const otherFailure = notices([refused('mail', { rejection: { kind: 'notSignedIn' } })], {
      mail: ['mail'],
      retry
    })
    expect(otherFailure.get(key('mail'))?.blockedMail).toBeUndefined()
  })

  it('keeps one line for a resent copy and one per waiting report', () => {
    const resent = notices(
      [
        refused('first', { payloadFingerprint: 'same' }),
        refused('again', { payloadFingerprint: 'same', submittedAt: 3, resolvedAt: 4 }),
        refused('other', { submittedAt: 5, resolvedAt: 6 })
      ],
      { mail: ['first', 'again', 'other'], retry }
    )
    expect(resent.has(key('first'))).toBe(false)
    expect(resent.get(key('again'))?.blockedMail?.key).toBe('same')
    expect(resent.get(key('other'))?.blockedMail?.key).toBe('fingerprint-other')
  })
})
