import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { writeInChat } from '../../../../../bots/bot-chat-status-line'
import { botRequestCardOf } from '../../../../../../shared/bots/requests/bot-request-card'
import { clientAskCard, readClientAskOutcome } from './client-ask-card'

vi.mock('../../../../../bots/bot-chat-status-line', () => ({ writeInChat: vi.fn() }))

// The card the asking chat got, as its journal reads it back.
function writtenCard(to: string) {
  vi.mocked(writeInChat).mockClear()
  clientAskCard({
    asker: 'orca_session_id:11111111-1111-4111-8111-111111111111',
    to,
    type: 'question',
    subject: 'Hello',
    client: { installationId: 'dd185177', computer: 'Mac' },
    bots: [{ id: '00349ff4-aa', name: '4HC3' }]
  }).write({ messageId: 'msg_ask' })
  const body = vi.mocked(writeInChat).mock.calls[0]?.[1]
  return body ? botRequestCardOf(body) : null
}

describe('the card a send to a paired computer’s agent saves', () => {
  it('names the agent `--to` meant, by its id or by its name in any case', () => {
    for (const to of ['bot:00349ff4-aa', 'bot:4hc3']) {
      expect(writtenCard(to)).toMatchObject({ toBotId: '00349ff4-aa', toBotName: '4HC3' })
    }
  })

  it('keeps the address for an agent that computer did not list', () => {
    expect(writtenCard('bot:Other')).toMatchObject({ toBotId: 'Other', toBotName: 'Other' })
  })
})

describe('a paired-computer ask card', () => {
  const db = new OrchestrationDb(':memory:')
  afterEach(() => db.db.exec('DELETE FROM messages; DELETE FROM peer_questions_out'))

  it('shows the newest answer: the result after the acceptance', () => {
    db.db
      .prepare(
        `INSERT INTO peer_questions_out (message_id, conversation_id, environment_id, peer_fingerprint, asker, awaiting)
         VALUES ('msg_ask', 'c', 'e', 'f', 'a', 0)`
      )
      .run()
    const insert = db.db.prepare(
      `INSERT INTO messages (id, from_handle, to_handle, subject, body, thread_id, payload)
       VALUES (?, 'peer', 'asker', 'Re', ?, 'msg_ask', ?)`
    )
    const answer = JSON.stringify({ botAnswer: true, requestId: 'msg_ask' })
    insert.run('msg_accept', 'on it', answer)
    insert.run('msg_note', 'unrelated', null)
    insert.run('msg_result', 'done: PR #42 is ready', answer)

    expect(readClientAskOutcome(db, 'msg_ask')).toMatchObject({
      outcome: 'answered',
      answer: 'done: PR #42 is ready'
    })
  })

  // A card saved with the `--to` id as its name reads the agent's name from the answer it got.
  it('names the agent its answer came from', () => {
    db.db
      .prepare(
        `INSERT INTO peer_questions_out (message_id, conversation_id, environment_id, peer_fingerprint, asker)
         VALUES ('msg_ask', 'c', 'e', 'f', 'a')`
      )
      .run()
    db.db
      .prepare(
        `INSERT INTO messages (id, from_handle, to_handle, subject, body, thread_id, payload)
         VALUES ('msg_answer', 'peer', 'asker', 'Re', 'Hello', 'msg_ask', ?)`
      )
      .run(
        JSON.stringify({
          requestId: 'msg_ask',
          botAnswer: { from: '4HC3', answers: 'your question', next: '' }
        })
      )
    expect(readClientAskOutcome(db, 'msg_ask')).toMatchObject({
      outcome: 'answered',
      botName: '4HC3'
    })
  })

  it('distinguishes a real decline from a question settled by an unpair or re-pair notice', () => {
    const insertQuestion = db.db.prepare(
      `INSERT INTO peer_questions_out (message_id, conversation_id, environment_id, peer_fingerprint, asker, awaiting)
       VALUES (?, 'c', 'e', 'f', 'a', 0)`
    )
    const insertReply = db.db.prepare(
      `INSERT INTO messages (id, from_handle, to_handle, subject, body, thread_id, payload)
       VALUES (?, 'peer', 'asker', 'Re', ?, ?, NULL)`
    )

    // Unpair/re-pair notice: no answer and no `${messageId}_declined` reply -> neutral 'unanswered'.
    insertQuestion.run('msg_unpaired')
    insertReply.run('msg_unpaired_notice', 'Studio Mac was unpaired.', 'msg_unpaired')
    expect(readClientAskOutcome(db, 'msg_unpaired')).toMatchObject({
      outcome: 'unanswered',
      answer: 'Studio Mac was unpaired.'
    })

    // Real decline (`${messageId}_declined`): 'dropped'.
    insertQuestion.run('msg_declined')
    insertReply.run('msg_declined_declined', 'Declined on Studio Mac.', 'msg_declined')
    expect(readClientAskOutcome(db, 'msg_declined')).toMatchObject({
      outcome: 'dropped',
      answer: 'Declined on Studio Mac.'
    })
  })
})
