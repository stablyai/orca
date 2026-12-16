import { describe, expect, it } from 'vitest'
import { agentJournalSubmissionKey } from '../../shared/agent-session/journal/agent-session-journal-item-key'
import { fillJournalConnectorReplies } from '../native-chat/agent-session-journal/connector-replies/journal-connector-replies'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnOutcome } from '../../shared/agent-status/lifecycle/agent-turn-outcome'
import { endedTurn } from './external-conversation-ended-turn'
import { ConnectorReplyOutbox } from '../connector-cloud/connector-reply-outbox'
import type { ConnectorReplyBody } from '../connector-cloud/connector-replies'
import { endRepliedTurn, type ChatTurnEnd } from './external-conversation-turn-ends'
import {
  admit,
  asked,
  installReplyMatrix,
  NOW,
  SLACK,
  start,
  submissionOf
} from './connector-reply-matrix.test-fixture'

// A request whose turn an ACP agent's steer-cancel cut short to take the next message: real journal
// file, admission writer, ended-turn reader, fill and recovery.

installReplyMatrix()

type Matrix = ReturnType<typeof start>

/** The turn `key` that `openerId` opened, ended interrupted with `outcome`. */
function interrupted(
  p: Matrix,
  key: string,
  openerId: string,
  outcome: AgentJournalTurnOutcome,
  steered = false
): AgentJournalRenderItem[] {
  return p.turn(key, openerId, 'interrupted').map((item) =>
    item.body.kind === 'turn'
      ? {
          ...item,
          body: { ...item.body, outcome, ...(steered ? { steered: true as const } : {}) }
        }
      : item
  )
}

/** The live end of turn `key`, as the turn-end watch reads and fills it. */
async function endLive(p: Matrix, key: string, outcome: AgentJournalTurnOutcome) {
  const turnId = `provider-${key}`
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reader calls only journalReads.
  const turn = await endedTurn(p.chat as never, 'chat-1', turnId, { epoch: 'e', sequence: 99 })
  const end = {
    ended: { at: 2 },
    news: { sessionId: 'chat-1', outcome },
    agent: 'claude',
    emit: () => {},
    turnFor: () => ({}),
    workersChecked: async () => {},
    current: () => true,
    leave: { settle: () => {} }
  }
  const link = { source: 'slack', externalId: SLACK.externalId, sessionId: 'chat-1', bot: {} }
  return endRepliedTurn(
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the end reads only these members.
    end as unknown as ChatTurnEnd,
    turn,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the end reads only source, externalId and bot.
    link as never,
    async () => [],
    p.fillTurn
  )
}

describe('a request whose turn was cut short to take the next message', () => {
  it('closes silently, and the next turn answers its own request', async () => {
    const p = start({ bot: true })
    admit(p.db, 'm1', asked('d1'))
    admit(p.db, 'm2', asked('d2'))
    p.show([p.message('m1'), ...interrupted(p, 'item:t1', 'm1', 'cancellation', true)])
    expect(await endLive(p, 'item:t1', 'cancellation')).toBe('told')
    p.show([...p.items(), p.message('m2'), ...p.turn('item:t2', 'm2', 'completed', 'Shipped.')])
    await endLive(p, 'item:t2', 'success')
    expect(p.outcomes()).toEqual({
      d1: { outcome: 'unattributed', head: 'd1' },
      d2: { outcome: 'answered', prose: 'Shipped.', head: 'd2' }
    })
  })

  it('posts nothing for it when the app sends replies itself (no outbox)', async () => {
    const p = start({ bot: true })
    admit(p.db, 'm1', asked('d1'))
    admit(p.db, 'm2', asked('d2'))
    p.show([p.message('m1'), ...interrupted(p, 'item:t1', 'm1', 'cancellation', true)])
    await endLive(p, 'item:t1', 'cancellation')
    p.show([...p.items(), p.message('m2'), ...p.turn('item:t2', 'm2', 'completed', 'Shipped.')])
    await endLive(p, 'item:t2', 'success')
    const posted: ConnectorReplyBody[] = []
    const outbox = new ConnectorReplyOutbox('account-a', () => p.journal, {
      owed: () => {},
      wake: () => {},
      route: () => ({
        outbox: false,
        client: {
          hostName: () => 'laptop',
          push: () => {},
          post: async (body) => {
            posted.push(body)
            return { ok: true, value: {} }
          }
        }
      })
    })
    await outbox.drain()
    outbox.retire()
    expect(posted.map(({ answerDeliveryId, text }) => [answerDeliveryId, text])).toEqual([
      ['d2', 'Shipped.']
    ])
    // Told by its silence: nothing of it is owed.
    expect(await p.journal.read('chat-1')).toEqual([])
  })

  it('still tells a request a person Stopped as cancelled', async () => {
    const p = start({ bot: true })
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), ...interrupted(p, 'item:t1', 'm1', 'cancellation')])
    await endLive(p, 'item:t1', 'cancellation')
    expect(p.outcomes()).toEqual({ d1: { outcome: 'cancelled', head: 'd1' } })
  })

  it('closes it the same way when boot recovery fills it after a crash', async () => {
    const before = start({ bot: true })
    admit(before.db, 'm1', asked('d1'))
    admit(before.db, 'm2', asked('d2'))
    before.db.close()
    const p = start({ bot: true, continuationsSettled: Promise.resolve() })
    p.show([p.message('m1'), ...interrupted(p, 'item:t1', 'm1', 'cancellation', true)])
    p.show([...p.items(), p.message('m2')])
    await p.recovery.boot()
    expect(p.outcomes().d1).toEqual({ outcome: 'unattributed', head: 'd1' })
  })

  it('keeps a superseded turn stopped before it answered', async () => {
    const p = start({ bot: true })
    admit(p.db, 'm1', asked('d1'))
    p.show([p.message('m1'), ...interrupted(p, 'item:t1', 'm1', 'superseded')])
    await endLive(p, 'item:t1', 'superseded')
    expect(p.outcomes()).toEqual({ d1: { outcome: 'interrupted', head: 'd1' } })
  })

  it('fills a steered send from a turn that began before the send', async () => {
    // The provider took d2's send into the turn d1's send already opened: that turn's row sits
    // before d2's own message, past every window a restart's recovery reads from the oldest send.
    const p = start({ bot: true })
    admit(p.db, 'm1', asked('d1'))
    admit(p.db, 'm2', asked('d2'))
    // The live end settled d1; d2 stays owed, answered only by t1's own words.
    expect(
      fillJournalConnectorReplies(
        p.db,
        [{ account: 'account-a', deliveryId: 'd1', outcome: 'answered', answerDeliveryId: 'd1' }],
        NOW
      )
    ).toBe(1)
    const m1 = p.message('m1')
    const said: AgentJournalRenderItem = {
      itemId: 'said-t1',
      revision: 1,
      sequence: m1.sequence,
      observedAt: m1.sequence,
      body: { kind: 'message', role: 'assistant', blocks: [{ type: 'text', text: 'Shipped.' }] },
      turnScope: { kind: 'turn', turnItemId: 'item:t1' }
    }
    const t1: AgentJournalRenderItem = {
      itemId: 'item:t1',
      revision: 1,
      sequence: m1.sequence,
      observedAt: m1.sequence,
      body: {
        kind: 'turn',
        turnId: 'provider-t1',
        state: 'completed',
        outcome: 'success',
        startedAt: NOW,
        userItemId: agentJournalSubmissionKey('m1')
      }
    }
    p.show(
      [p.message('m1'), said, t1, p.message('m2')],
      [
        submissionOf('m1', { answeredInTurn: { turnItemId: 'item:t1', via: 'start' } }),
        submissionOf('m2', { answeredInTurn: { turnItemId: 'item:t1', via: 'steer' } })
      ]
    )
    await p.recovery.boot()
    expect(p.outcomes()).toEqual({
      d1: { outcome: 'answered', head: 'd1' },
      // The turn's whole answer joins each delivery it took; the head stays the turn's opener's.
      d2: { outcome: 'answered', prose: 'Shipped.', head: 'd1' }
    })
  })
})
