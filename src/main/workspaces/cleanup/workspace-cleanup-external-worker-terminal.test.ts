import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { listWorkerCreatedWorktrees } from '../../runtime/orchestration/db/worker-dispatch/worker-created-worktrees'
import { readBotOrchestrationSnapshot } from './workspace-cleanup-bot-orchestration'

const LOCAL_SCOPE = JSON.stringify({ kind: 'local', hostId: 'local' })
const CREATED_EFFECTS = (worktreeId: string): string =>
  JSON.stringify([{ kind: 'worktree', id: worktreeId, action: 'created_child', createdAt: 0 }])

type FollowUp = {
  workerState: string | null
  dispatchStatus: string
  ownershipState: string
  releaseState: string
  retainedReason: string
}

const openDbs: OrchestrationDb[] = []

afterEach(() => {
  while (openDbs.length > 0) {
    openDbs.pop()?.close()
  }
})

// A reopened worker chat: the creator released its terminal, then a follow-up reused the chat as an external terminal.
function seedReopenedChat(worktreeId: string, followUp: FollowUp): OrchestrationDb {
  const db = new OrchestrationDb(':memory:')
  openDbs.push(db)
  db.db.exec(`INSERT INTO runs (id, objective) VALUES ('run-1', 'bot')`)
  const insertContext = db.db.prepare(
    `INSERT INTO dispatch_contexts (id, run_id, task_id, assignee_handle, origin_ref, status)
     VALUES (?, 'run-1', ?, 'term-1', 'bot-item:item-1', ?)`
  )
  const insertWorker = db.db.prepare(
    `INSERT INTO worker_dispatches (dispatch_id, state, stage, worktree_id, agent_terminal_handle, effects)
     VALUES (?, ?, ?, ?, 'term-1', ?)`
  )
  const insertTerminal = db.db.prepare(
    `INSERT INTO worker_terminal_resources (
       id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle, host_scope,
       ownership_state, release_state, retained_reason, created_at
     ) VALUES (?, ?, ?, ?, 'term-1', ?, ?, ?, ?, '2026-10-01 00:00:00')`
  )
  insertContext.run('d-create', 'task-create', 'completed')
  insertWorker.run('d-create', 'succeeded', 'released', worktreeId, CREATED_EFFECTS(worktreeId))
  insertTerminal.run(
    'res-create',
    'd-create',
    'd-create',
    worktreeId,
    LOCAL_SCOPE,
    'released',
    'released',
    null
  )
  insertContext.run('d-follow', 'task-follow', followUp.dispatchStatus)
  if (followUp.workerState !== null) {
    insertWorker.run('d-follow', followUp.workerState, 'input_accepted', worktreeId, '[]')
  }
  insertTerminal.run(
    'res-follow',
    'd-follow',
    'd-follow',
    worktreeId,
    LOCAL_SCOPE,
    followUp.ownershipState,
    followUp.releaseState,
    followUp.retainedReason
  )
  return db
}

const SETTLED_EXTERNAL: FollowUp = {
  workerState: 'succeeded',
  dispatchStatus: 'completed',
  ownershipState: 'external',
  releaseState: 'not_requested',
  retainedReason: 'external_terminal'
}

describe('external worker terminal cleanup holds', () => {
  it.each([
    ['settled external owner', SETTLED_EXTERNAL, false],
    ['unsettled worker', { ...SETTLED_EXTERNAL, workerState: 'ready' }, true],
    ['unsettled dispatch context', { ...SETTLED_EXTERNAL, dispatchStatus: 'dispatched' }, true],
    ['orphan owner', { ...SETTLED_EXTERNAL, workerState: null }, true],
    [
      'owned terminal',
      {
        ...SETTLED_EXTERNAL,
        ownershipState: 'owned',
        releaseState: 'retained',
        retainedReason: 'user_kept'
      },
      true
    ]
  ])('%s: both cleanup readers agree on the hold', (_label, followUp, held) => {
    const worktreeId = 'repo-1::/tmp/wt-reopened-chat'
    const db = seedReopenedChat(worktreeId, followUp)
    const snapshot = readBotOrchestrationSnapshot({
      getOrchestrationDb: () => db,
      worktreeIds: [worktreeId],
      bots: []
    })
    const evidence = snapshot.status === 'ok' ? snapshot.byWorktreeId.get(worktreeId) : undefined
    expect(evidence?.hasActiveOrRetainedWorker).toBe(held)
    expect(listWorkerCreatedWorktrees(db, [worktreeId]).get(worktreeId)?.released).toBe(!held)
  })
})
