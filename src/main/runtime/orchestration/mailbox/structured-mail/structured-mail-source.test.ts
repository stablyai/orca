import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { structuredMailBatchSource, structuredMailSource } from './structured-mail-source'
import { isConversationReport } from '../../../../external-conversations/external-conversation-turn-opener'
import type { DispatchStatus } from '../../db/orchestration-records'

describe('structured mail conversation routing', () => {
  let db: OrchestrationDb
  afterEach(() => db?.close())

  function deliveredAfter(status: DispatchStatus, turnSource?: 'connector') {
    db = new OrchestrationDb(':memory:')
    const run = db.createRun({
      objective: 'thread work',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'work' })
    const dispatch = db.createDispatchContext({
      taskId: task.id,
      assigneeHandle: 'term_worker',
      creator: {
        kind: 'terminal',
        handle: 'term_coordinator',
        ...(turnSource ? { turnSource } : {})
      },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    const message = db.insertMessage({
      runId: run.id,
      from: 'term_worker',
      to: `run:${run.id}`,
      subject: 'Usage limit',
      type: 'escalation',
      senderDispatchId: dispatch.id
    })
    // Delivery can be held past settlement, so the Dispatch's state at delivery is arbitrary.
    db.db.prepare('UPDATE dispatch_contexts SET status = ? WHERE id = ?').run(status, dispatch.id)
    const from = structuredMailSource({
      db,
      mailboxHandle: `run:${run.id}`,
      dispatchId: null,
      batch: [message],
      senderSnapshot: () => ({ name: 'worker', agent: null })
    })
    return isConversationReport({ kind: 'message', role: 'user', blocks: [], from })
  }

  const statuses: DispatchStatus[] = [
    'pending',
    'dispatched',
    'completed',
    'failed',
    'circuit_broken'
  ]

  it.each(statuses)(
    'routes mail from a connector-started Dispatch to its thread when %s',
    (status) => {
      expect(deliveredAfter(status, 'connector')).toBe(true)
    }
  )

  it('keeps mail from an Orca-started Dispatch in Orca', () => {
    expect(deliveredAfter('failed')).toBe(false)
  })
})

it("sends the owner's answer to an item question a thread asked back to that thread, and only Orca's item mail", () => {
  const db = new OrchestrationDb(':memory:')
  const asker = 'orca_session_id:11111111-1111-4111-8111-111111111111'
  const other = 'orca_session_id:22222222-2222-4222-8222-222222222222'
  try {
    const answersThere = (
      from: string,
      askedInConversation: string | undefined,
      sessionId = asker
    ) => {
      const message = db.insertMessage({
        from,
        ...(from === 'orca:items' ? { orcaAuthored: 'item-mail' as const } : {}),
        to: sessionId,
        subject: 'Item #4 answered',
        type: 'status',
        payload: JSON.stringify({
          botItems: [],
          ...(askedInConversation ? { askedInConversation } : {})
        })
      })
      const source = structuredMailSource({
        db,
        mailboxHandle: sessionId,
        dispatchId: null,
        batch: [message],
        senderSnapshot: () => ({ name: 'Items', agent: null }),
        sessionId
      })
      return isConversationReport({ kind: 'message', role: 'user', blocks: [], from: source })
    }

    expect(answersThere('orca:items', asker)).toBe(true)
    // Another chat reading it, item mail no thread asked, and anyone else's payload stay in Orca.
    expect(answersThere('orca:items', asker, other)).toBe(false)
    expect(answersThere('orca:items', undefined)).toBe(false)
    expect(answersThere(other, asker)).toBe(false)
  } finally {
    db.close()
  }
})

it.each([
  ['answer first', true],
  ['other first', false]
])(
  'everyMemberSource preserves message-specific historicalAnswerSender identity (%s)',
  (_label, answerFirst) => {
    const db = new OrchestrationDb(':memory:')
    try {
      const coordSession = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
      const run = db.createRun({
        objective: 'historical answer',
        coordinatorHandle: `orca_session_id:${coordSession}`,
        coordinatorPaneKey: null,
        coordinatorOrcaSessionId: coordSession
      })
      const task = db.createTask({ runId: run.id, spec: 'work' })
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'term_worker',
        creator: { kind: 'terminal', handle: `orca_session_id:${coordSession}` },
        maxDepth: Number.MAX_SAFE_INTEGER
      })
      const { question } = db.createQuestion({
        runId: run.id,
        dispatchId: dispatch.id,
        askerHandle: 'term_worker',
        question: 'which?'
      })
      const threadId = question.message_id
      const { message: answerMsg } = db.answerQuestion({
        messageId: threadId,
        runId: run.id,
        body: 'option A',
        consumerGeneration: run.consumer_generation
      })
      const mailbox = `dispatch:${dispatch.id}`
      const otherMsg = db.insertMessage({
        runId: run.id,
        from: `run:${run.id}`,
        to: mailbox,
        subject: 'note',
        type: 'status',
        threadId
      })
      // Both messages predate run.updated_at and share identical timestamps and thread_id.
      const earlier = '2020-01-01 00:00:00'
      const later = '2099-01-01 00:00:00'
      db.db
        .prepare('UPDATE messages SET created_at = ? WHERE id IN (?, ?)')
        .run(earlier, answerMsg.id, otherMsg.id)
      db.db.prepare('UPDATE runs SET updated_at = ? WHERE id = ?').run(later, run.id)

      const a = db.getMessageById(answerMsg.id)!
      const b = db.getMessageById(otherMsg.id)!
      const ordered = answerFirst ? [a, b] : [b, a]
      const baseInput = {
        db,
        mailboxHandle: mailbox,
        dispatchId: dispatch.id,
        senderSnapshot: () => ({ name: 'coord', agent: null })
      }
      const memberSources: ReturnType<typeof structuredMailSource>[] = []
      structuredMailBatchSource({ ...baseInput, batch: ordered }).everyMemberSource((source) => {
        memberSources.push(source)
        return true
      })
      const singletons = ordered.map((message) =>
        structuredMailSource({ ...baseInput, batch: [message] })
      )
      expect(singletons[0]!.senders[0]!.party.orcaSessionId).not.toBe(
        singletons[1]!.senders[0]!.party.orcaSessionId
      )
      expect(memberSources).toEqual(singletons)
    } finally {
      db.close()
    }
  }
)
