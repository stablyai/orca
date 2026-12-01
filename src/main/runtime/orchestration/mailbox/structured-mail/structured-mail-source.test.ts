import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import { structuredMailSource } from './structured-mail-source'
import { isConversationReport } from '../../../../external-conversations/external-conversation-turn-opener'
import type { DispatchStatus } from '../../db/orchestration-records'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'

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

  it.each([
    { continuation: 'retry', sameCreator: true, connector: true, reportsThere: true },
    { continuation: 'follow-up', sameCreator: false, connector: true, reportsThere: false },
    { continuation: 'follow-up', sameCreator: true, connector: false, reportsThere: false }
  ])(
    'routes $continuation reports to the thread ($sameCreator, $connector) only with inherited provenance',
    ({ continuation, sameCreator, connector, reportsThere }) => {
      db = new OrchestrationDb(':memory:')
      const creator = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
      const other = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
      const caller = sameCreator ? creator : other
      const run = db.createRun({
        objective: 'thread work',
        coordinatorHandle: 'term_creator',
        coordinatorPaneKey: null
      })
      const start = { maxDepth: 3, startOptions: {}, taskRunId: run.id }
      const first = db.createStartingWorkerDispatch({
        ...start,
        taskSpec: 'First try',
        creator: {
          kind: 'terminal',
          handle: 'term_creator',
          orcaSessionId: creator,
          ...(connector ? { turnSource: 'connector' } : {})
        }
      })
      db.failWorkerStart(first.dispatch.id, 'dispatch_input', 'Earlier attempt ended')
      const { dispatch } = db.createStartingWorkerDispatch({
        ...start,
        ...(continuation === 'retry'
          ? { taskId: first.task.id, retryOf: first.dispatch.id }
          : { taskSpec: 'Follow up', followUpOf: first.dispatch.id }),
        creator: { kind: 'terminal', handle: 'term_creator', orcaSessionId: caller }
      })
      expect(dispatch.creator_turn_source).toBe(reportsThere ? 'connector-inherited' : null)
      const mailboxHandle = formatOrcaSessionAddress(caller)
      const message = db.insertMessage({
        from: `dispatch:${dispatch.id}`,
        to: mailboxHandle,
        runId: run.id,
        subject: 'Worker finished',
        type: 'worker_done',
        payload: JSON.stringify({
          taskId: dispatch.task_id,
          dispatchId: dispatch.id,
          outcome: 'succeeded'
        })
      })
      const source = structuredMailSource({
        db,
        mailboxHandle,
        dispatchId: null,
        batch: [message],
        senderSnapshot: () => ({ name: 'Worker', agent: null })
      })
      expect(source.senders).toMatchObject([{ relation: 'worker' }])
      expect(source.senders[0]?.toConversation).toBe(reportsThere ? true : undefined)
    }
  )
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
