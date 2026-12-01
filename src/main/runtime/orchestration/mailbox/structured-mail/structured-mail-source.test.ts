import { afterEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import { structuredMailSource } from './structured-mail-source'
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

  it('keeps connector routing on follow-up and retry Dispatches from the same creator', () => {
    db = new OrchestrationDb(':memory:')
    const coordinator = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
    const otherCoordinator = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
    const run = db.createRun({
      objective: 'thread work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: coordinator
    })
    const startAndSettle = (
      creator: ReturnType<typeof testOrcaSessionId>,
      opts: {
        turnSource?: 'connector'
        followUpOf?: string
        retryOf?: string
        taskId?: string
        status?: DispatchStatus
      } = {}
    ) => {
      const started = db.createStartingWorkerDispatch({
        ...(opts.taskId ? { taskId: opts.taskId } : { taskSpec: 'work', taskRunId: run.id }),
        startOptions: {},
        creator: {
          kind: 'session',
          orcaSessionId: creator,
          ...(opts.turnSource ? { turnSource: opts.turnSource } : {})
        },
        maxDepth: Number.MAX_SAFE_INTEGER,
        followUpOf: opts.followUpOf,
        retryOf: opts.retryOf
      })
      db.db
        .prepare('UPDATE dispatch_contexts SET status = ?, assignee_handle = ? WHERE id = ?')
        .run(opts.status ?? 'completed', `term_${started.dispatch.id}`, started.dispatch.id)
      if (opts.status === 'failed') {
        db.db
          .prepare("UPDATE worker_dispatches SET state = 'failed' WHERE dispatch_id = ?")
          .run(started.dispatch.id)
      }
      return started
    }
    const reportsThere = (dispatchId: string) => {
      const message = db.insertMessage({
        runId: run.id,
        from: `term_${dispatchId}`,
        to: `run:${run.id}`,
        subject: 'Done',
        type: 'worker_done',
        payload: JSON.stringify({ dispatchId }),
        senderDispatchId: dispatchId
      })
      const from = structuredMailSource({
        db,
        mailboxHandle: `run:${run.id}`,
        dispatchId: null,
        batch: [message],
        senderSnapshot: () => ({ name: 'worker', agent: null })
      })
      return isConversationReport({ kind: 'message', role: 'user', blocks: [], from })
    }

    const first = startAndSettle(coordinator, { turnSource: 'connector' })
    const followUp = startAndSettle(coordinator, { followUpOf: first.dispatch.id })
    expect(followUp.dispatch.creator_turn_source).toBeNull()
    expect(reportsThere(followUp.dispatch.id)).toBe(true)

    // Multi-hop follow-up by the same creator keeps connector routing.
    const secondFollowUp = startAndSettle(coordinator, { followUpOf: followUp.dispatch.id })
    expect(reportsThere(secondFollowUp.dispatch.id)).toBe(true)

    // Retry of a failed connector dispatch by the same creator keeps connector routing.
    const failed = startAndSettle(coordinator, { turnSource: 'connector', status: 'failed' })
    db.db.prepare("UPDATE tasks SET status = 'failed' WHERE id = ?").run(failed.task.id)
    const retry = startAndSettle(coordinator, {
      taskId: failed.task.id,
      retryOf: failed.dispatch.id
    })
    expect(reportsThere(retry.dispatch.id)).toBe(true)

    // A different creator resuming the worker does not inherit the original creator's turn source.
    const otherFollowUp = startAndSettle(otherCoordinator, {
      followUpOf: secondFollowUp.dispatch.id
    })
    expect(reportsThere(otherFollowUp.dispatch.id)).toBe(false)

    // A follow-up of an Orca-started worker stays in Orca.
    const localFirst = startAndSettle(coordinator)
    const localFollowUp = startAndSettle(coordinator, { followUpOf: localFirst.dispatch.id })
    expect(reportsThere(localFollowUp.dispatch.id)).toBe(false)
  })

  it('caches follow-up ancestry across separate mail cards per database', () => {
    db = new OrchestrationDb(':memory:')
    const coordinator = testOrcaSessionId('33333333-3333-4333-8333-333333333333')
    const run = db.createRun({
      objective: 'thread work',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: coordinator
    })
    const makeChain = (turnSource?: 'connector') => {
      let prev: string | undefined
      for (let i = 0; i <= 20; i += 1) {
        const started = db.createStartingWorkerDispatch({
          taskSpec: `step ${i}`,
          taskRunId: run.id,
          startOptions: {},
          creator: {
            kind: 'session',
            orcaSessionId: coordinator,
            ...(i === 0 && turnSource ? { turnSource } : {})
          },
          maxDepth: Number.MAX_SAFE_INTEGER,
          followUpOf: prev
        })
        db.db
          .prepare('UPDATE dispatch_contexts SET status = ?, assignee_handle = ? WHERE id = ?')
          .run('completed', `term_${started.dispatch.id}`, started.dispatch.id)
        prev = started.dispatch.id
      }
      return prev!
    }
    const connectorTip = makeChain('connector')
    const localTip = makeChain()
    let reads = 0
    const originalGet = db.getDispatchContextById.bind(db)
    db.getDispatchContextById = (id: string) => {
      if (id !== connectorTip && id !== localTip) {
        reads += 1
      }
      return originalGet(id)
    }

    for (let i = 0; i < 50; i += 1) {
      const msg = db.insertMessage({
        runId: run.id,
        from: `term_${connectorTip}`,
        to: `run:${run.id}`,
        subject: `Update ${i}`,
        type: 'status',
        senderDispatchId: connectorTip
      })
      const from = structuredMailSource({
        db,
        mailboxHandle: `run:${run.id}`,
        dispatchId: null,
        batch: [msg],
        senderSnapshot: () => ({ name: 'worker', agent: null })
      })
      expect(isConversationReport({ kind: 'message', role: 'user', blocks: [], from })).toBe(true)
    }
    expect(reads).toBe(20)

    const localMsg = db.insertMessage({
      runId: run.id,
      from: `term_${localTip}`,
      to: `run:${run.id}`,
      subject: 'Local update',
      type: 'status',
      senderDispatchId: localTip
    })
    const localFrom = structuredMailSource({
      db,
      mailboxHandle: `run:${run.id}`,
      dispatchId: null,
      batch: [localMsg],
      senderSnapshot: () => ({ name: 'worker', agent: null })
    })
    expect(
      isConversationReport({ kind: 'message', role: 'user', blocks: [], from: localFrom })
    ).toBe(false)
    expect(reads).toBe(40)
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
