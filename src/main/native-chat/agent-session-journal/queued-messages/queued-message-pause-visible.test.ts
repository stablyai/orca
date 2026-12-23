import { describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../../../../shared/agent-session/journal/agent-session-message-source'
import type { DerivedQueuePause } from './queued-message-pause'
import { visibleResumableQueuePause } from './queued-message-pause-visible'

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

function card(messageId: string, sequence: number, from?: AgentMessageSource) {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: messageId }],
    ...(from ? { from } : {})
  }
  return {
    messageId,
    state: 'waiting',
    holdReason: null,
    queuedAt: { epoch: 'e', sequence },
    unattended: from !== undefined,
    body
  }
}

function pause(reason: DerivedQueuePause['reason'], sequence: number): DerivedQueuePause {
  return { reason, since: { epoch: 'e', sequence } }
}

describe('visibleResumableQueuePause', () => {
  it('shows a restart hold over the person’s card', () => {
    const restarted = pause('restarted', 10)
    expect(visibleResumableQueuePause([restarted], [card('a', 5)])).toBe(restarted)
  })

  it('keeps a restart hold over mail alone silent', () => {
    expect(visibleResumableQueuePause([pause('restarted', 10)], [card('m', 5, MAIL)])).toBeNull()
  })

  it('keeps a restart hold over mail silent under a newer Stop', () => {
    const pauses = [pause('stopped', 20), pause('restarted', 10)]
    expect(visibleResumableQueuePause(pauses, [card('m', 5, MAIL)])).toBeNull()
  })

  it('shows a newer Stop over the person’s card as stopped', () => {
    const stopped = pause('stopped', 20)
    expect(visibleResumableQueuePause([stopped, pause('restarted', 10)], [card('a', 5)])).toBe(
      stopped
    )
  })

  it('shows a newer restart over an older Stop as restarted', () => {
    const restarted = pause('restarted', 20)
    expect(visibleResumableQueuePause([pause('stopped', 10), restarted], [card('a', 5)])).toBe(
      restarted
    )
  })

  it('ignores the person’s card queued after the restart', () => {
    expect(visibleResumableQueuePause([pause('restarted', 10)], [card('a', 15)])).toBeNull()
  })

  it('shows a lost conversation over the person’s card behind an older hold on mail alone', () => {
    const lost = { ...pause('restarted', 20), lostConversation: true as const }
    const cards = [card('m', 5, MAIL), card('a', 15)]
    expect(visibleResumableQueuePause([pause('restarted', 10), lost], cards)).toBe(lost)
  })

  it('keeps a clear silent', () => {
    expect(
      visibleResumableQueuePause([pause('cleared', 10), pause('restarted', 20)], [card('a', 5)])
    ).toBeNull()
  })
})
