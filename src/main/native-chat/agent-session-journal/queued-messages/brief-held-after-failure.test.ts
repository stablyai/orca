import { describe, expect, it } from 'vitest'
import type { AgentJournalMessageItem } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentMessageSource } from '../../../../shared/agent-session/journal/agent-session-message-source'
import { briefHeldByFailedTurn } from './brief-held-after-failure'
import type { DerivedQueuePause, QueueCard } from './queued-message-pause'

const MAIL: AgentMessageSource = {
  kind: 'agent',
  senders: [],
  orchestration: { message: 'mail-notice', mailbox: 'term_b', dispatchId: null, messages: [] }
}

function brief(messageId: string, sequence: number): QueueCard {
  const body: AgentJournalMessageItem = {
    kind: 'message',
    role: 'user',
    blocks: [{ type: 'text', text: messageId }]
  }
  return {
    messageId,
    state: 'waiting',
    holdReason: null,
    queuedAt: { epoch: 'e', sequence },
    body
  }
}

function mailCard(messageId: string, sequence: number): QueueCard {
  return {
    ...brief(messageId, sequence),
    body: { kind: 'message', role: 'user', blocks: [], from: MAIL }
  }
}

function pause(
  reason: DerivedQueuePause['reason'],
  sequence: number,
  extra: Partial<DerivedQueuePause> = {}
): DerivedQueuePause {
  return { reason, since: { epoch: 'e', sequence }, ...extra }
}

describe('briefHeldByFailedTurn', () => {
  it('sees a coordinator brief queued after a failed turn as held', () => {
    expect(briefHeldByFailedTurn([pause('failed', 10)], [brief('t1', 15)])).toBe(true)
  })

  it('holds a brief queued before the failure too: the pause covers the whole queue', () => {
    expect(briefHeldByFailedTurn([pause('failed', 10)], [brief('t1', 5)])).toBe(true)
  })

  it('holds mail while the failure awaits continue, like the queue does', () => {
    expect(briefHeldByFailedTurn([pause('failed', 10)], [mailCard('m1', 15)])).toBe(true)
  })

  it('releases mail when the failure lets mail run (mailRuns)', () => {
    expect(
      briefHeldByFailedTurn([pause('failed', 10, { mailRuns: true })], [mailCard('m1', 15)])
    ).toBe(false)
  })

  it('releases a group-room brief when the failed pause lets the room go on', () => {
    expect(
      briefHeldByFailedTurn([pause('failed', 10, { room: 'goes-on' })], [brief('t1', 15)])
    ).toBe(false)
  })

  it('needs a failed pause: other holds are visible and lift with their own action', () => {
    expect(briefHeldByFailedTurn([pause('stopped', 10)], [brief('t1', 15)])).toBe(false)
    expect(briefHeldByFailedTurn([], [brief('t1', 15)])).toBe(false)
  })

  it('ignores a card the queue itself already holds', () => {
    expect(
      briefHeldByFailedTurn(
        [pause('failed', 10)],
        [{ ...brief('t1', 15), state: 'returned', holdReason: 'send-failed' }]
      )
    ).toBe(false)
  })
})
