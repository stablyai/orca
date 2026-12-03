import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../../../orchestration/db/orchestration-db'
import { readClientAskOutcome } from './client-ask-card'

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
})
