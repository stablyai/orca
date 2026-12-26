import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { takeMailHandedToCutTurn } from './restart-cut-mail'

let db: OrchestrationDb
afterEach(() => db.close())

describe('mail a restart cut', () => {
  it('is taken by the resumed conversation, so it is never handed out twice', () => {
    db = new OrchestrationDb(':memory:')
    const run = db.runs.createRun({
      objective: 'work',
      coordinatorHandle: 'coord',
      coordinatorPaneKey: 'tab:11111111-1111-4111-8111-111111111111'
    })
    const task = db.tasks.createTask({ runId: run.id, spec: 'two parts' })
    const dispatch = db.dispatches.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_cut',
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const mailbox = `dispatch:${dispatch.id}`
    const part2 = db.messages.insertMessage({
      runId: run.id,
      from: 'coord',
      to: mailbox,
      subject: 'part 2',
      type: 'dispatch'
    })
    // The cut turn ran `check` and got part 2, then the restart came before its acknowledgement.
    const handed = db.mailboxDeliveries.getOrCreateMailboxDelivery({
      runId: run.id,
      mailboxHandle: mailbox,
      consumerGeneration: dispatch.consumer_generation
    })
    expect(handed?.delivery.message_ids).toContain(part2.id)

    takeMailHandedToCutTurn(db, mailbox, 'term_resumed')

    expect(db.inbox.getMessageById(part2.id)).toMatchObject({ read: 1 })
    expect(db.mailboxDeliveries.hasOutstandingMailboxDelivery(mailbox)).toBe(false)
    expect(db.inbox.getUnreadMessages(mailbox, ['dispatch'])).toEqual([])
  })
})
