import { mkdtempSync, rmSync } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { OrchestrationDb } from '../orchestration-db'
import { OrchestrationError } from '../../orchestration-error'
import { getPendingWorkerStartRecovery } from '../../../rpc/orchestration/mutations/orchestration-mutation-receipt'
import { recordWorkerResumeSession } from '../dispatch-context/worker-follow-up-lineage'
import { claimWorkerRestartResume, rebindRestartedWorkerTerminal } from './worker-restart-resume'
import { settleRestartCutWorkerStart } from './restart-cut-worker-start'
import {
  recordCreatedWorkspace,
  reserveRemoteAttachmentWorkspace
} from './worker-workspace-exclusivity'

const A = 'repo::/work/a'
const B = 'repo::/work/b'
const opened: OrchestrationDb[] = []
const dirs: string[] = []

afterEach(() => {
  opened.splice(0).forEach((db) => db.close())
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function open(file = ':memory:'): OrchestrationDb {
  const db = new OrchestrationDb(file)
  opened.push(db)
  return db
}

function run(db: OrchestrationDb, name: string): string {
  return db.createRun({
    objective: name,
    coordinatorHandle: `term_${name}`,
    coordinatorPaneKey: `tab_${name}:leaf_${name}`
  }).id
}

type Start = {
  runId: string
  worktreeId?: string
  exclusive?: boolean
  taskId?: string
  retryOf?: string
  requestId?: string
  reusedTerminal?: string
}

function start(db: OrchestrationDb, request: Start) {
  const worktreeId = request.worktreeId ?? A
  const exclusive = request.exclusive === true
  return db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    ...(request.taskId ? { taskId: request.taskId } : { taskSpec: 'edit the workspace' }),
    taskRunId: request.runId,
    retryOf: request.retryOf,
    startOptions: { resolvedWorktreeId: worktreeId },
    workspaceAdmission: { worktreeId, exclusive, reusedTerminalHandle: request.reusedTerminal },
    runtimeEpoch: 'runtime-1',
    ...(request.requestId
      ? {
          mutationReceipt: {
            callerFingerprint: 'caller',
            requestId: request.requestId,
            method: 'orchestration.workerStart',
            payloadHash: `hash-${request.requestId}`
          }
        }
      : {})
  })
}

function refusal(action: () => unknown): OrchestrationError {
  try {
    action()
  } catch (error) {
    if (error instanceof OrchestrationError) {
      return error
    }
    throw error
  }
  throw new Error('the start was admitted')
}

let terminals = 0
function placeReady(db: OrchestrationDb, dispatchId: string, worktreeId = A): string {
  terminals += 1
  db.prepareStartingWorkerAuthority({
    dispatchId,
    handle: `term_worker_${terminals}`,
    paneKey: `tab_w${terminals}:leaf_w${terminals}`,
    processIncarnation: `pty-${terminals}:00000000-0000-4000-8000-${String(terminals).padStart(12, '0')}`,
    worktreeId,
    effects: [],
    setupState: 'not_applicable',
    terminalOwnership: 'created'
  })
  db.markWorkerDispatchReady(dispatchId)
  return db.getWorkerTerminalResourceByOwner(dispatchId)!.id
}

function fail(db: OrchestrationDb, taskId: string, dispatchId: string): void {
  expect(
    db.settleWorkerReport({ taskId, dispatchId, outcome: 'failed', result: 'failed' }).action
  ).toBe('settled')
}

function release(db: OrchestrationDb, dispatchId: string): void {
  const requested = db.requestWorkerTerminalRelease(dispatchId)
  expect(requested.disposition).toBe('requested')
  db.settleWorkerTerminalRelease(requested.resource!.id, dispatchId)
}

function dispatchCount(db: OrchestrationDb): number {
  return Number(db.db.prepare('SELECT COUNT(*) AS n FROM dispatch_contexts').get()!.n)
}

describe('exclusive workspace admission', () => {
  it('admits one writer until the holder settles and its terminal is released', () => {
    const db = open()
    const one = run(db, 'one')
    const two = run(db, 'two')
    const holder = start(db, { runId: one, exclusive: true })

    const before = dispatchCount(db)
    for (const competitor of [{ exclusive: true }, { exclusive: false }]) {
      expect(refusal(() => start(db, { runId: two, ...competitor }))).toMatchObject({
        code: 'workspace_reserved',
        data: { dispatchId: holder.dispatch.id }
      })
    }
    expect(dispatchCount(db)).toBe(before)
    expect(start(db, { runId: two, worktreeId: B, exclusive: true }).worker.state).toBe('starting')

    placeReady(db, holder.dispatch.id)
    fail(db, holder.task.id, holder.dispatch.id)
    // Settled, then release pending: the old writer may still be running.
    expect(refusal(() => start(db, { runId: two }))).toMatchObject({ code: 'workspace_reserved' })
    const requested = db.requestWorkerTerminalRelease(holder.dispatch.id)
    expect(requested.disposition).toBe('requested')
    expect(refusal(() => start(db, { runId: two }))).toMatchObject({ code: 'workspace_reserved' })
    db.settleWorkerTerminalRelease(requested.resource!.id, holder.dispatch.id)

    // Not asked again: the retry of an exclusive start stays exclusive.
    const retry = { runId: one, taskId: holder.task.id, retryOf: holder.dispatch.id }
    const successor = start(db, { ...retry, requestId: 'retry-1' })
    // The same request finds its accepted Dispatch; any other request is refused.
    expect(refusal(() => start(db, { ...retry, requestId: 'retry-1' }))).toMatchObject({
      code: 'operation_unknown'
    })
    const receipt = db.getMutationReceipt('caller', 'retry-1')!
    expect(getPendingWorkerStartRecovery(receipt.method, receipt.receipt)).toEqual({
      dispatchId: successor.dispatch.id
    })
    expect(refusal(() => start(db, { runId: two }))).toMatchObject({
      code: 'workspace_reserved',
      data: { dispatchId: successor.dispatch.id }
    })
  })

  it('keeps the reservation when the terminal of a settled exclusive worker is reused', () => {
    const db = open()
    const one = run(db, 'one')
    const two = run(db, 'two')
    const holder = start(db, { runId: one, exclusive: true })
    placeReady(db, holder.dispatch.id)
    const terminal = db.getWorkerTerminalResourceByOwner(holder.dispatch.id)!.terminal_handle
    fail(db, holder.task.id, holder.dispatch.id)

    const reuse = start(db, { runId: two, reusedTerminal: terminal })
    expect(
      db.db
        .prepare(`SELECT json_extract(start_options, '$.exclusiveWorkspace') AS exclusive
                    FROM worker_dispatches WHERE dispatch_id = ?`)
        .get(reuse.dispatch.id)
    ).toEqual({ exclusive: 1 })
    expect(refusal(() => start(db, { runId: two }))).toMatchObject({ code: 'workspace_reserved' })
  })

  it('holds a workspace for a worker a paired Orca attached here, and refuses one beside a holder', () => {
    const db = open()
    const one = run(db, 'one')
    const attach = (dispatchId: string) => {
      db.createRemoteDispatchAttachment({
        dispatchId,
        taskId: `task_${dispatchId}`,
        homePeerFingerprint: 'home',
        protocolVersion: 1,
        runtimeEpoch: 'runtime-1',
        mutationReceipt: {
          callerFingerprint: 'home',
          requestId: dispatchId,
          method: 'orchestration.federationAttachStart',
          payloadHash: dispatchId
        }
      })
    }
    attach('ctx_attached')
    reserveRemoteAttachmentWorkspace(db, 'ctx_attached', A)
    expect(refusal(() => start(db, { runId: one, exclusive: true }))).toMatchObject({
      code: 'workspace_reserved',
      data: { dispatchId: 'ctx_attached' }
    })

    const holder = start(db, { runId: one, worktreeId: B, exclusive: true })
    attach('ctx_beside')
    expect(refusal(() => reserveRemoteAttachmentWorkspace(db, 'ctx_beside', B))).toMatchObject({
      code: 'workspace_reserved',
      data: { dispatchId: holder.dispatch.id }
    })
    expect(db.getRemoteDispatchAttachment('ctx_beside')?.worktree_id).toBeNull()
  })

  it('holds a workspace a paired Orca worker settled in until its terminal is released', () => {
    const db = open()
    const one = run(db, 'one')
    db.createRemoteDispatchAttachment({
      dispatchId: 'ctx_attached',
      taskId: 'task_attached',
      homePeerFingerprint: 'home',
      protocolVersion: 1,
      runtimeEpoch: 'runtime-1',
      mutationReceipt: {
        callerFingerprint: 'home',
        requestId: 'attach',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'attach'
      }
    })
    reserveRemoteAttachmentWorkspace(db, 'ctx_attached', A)
    db.db
      .prepare(`UPDATE remote_dispatch_attachments SET state = 'failed' WHERE dispatch_id = ?`)
      .run('ctx_attached')
    db.db
      .prepare(
        `INSERT INTO worker_terminal_resources (id, origin_dispatch_id, owner_dispatch_id, worktree_id, terminal_handle)
         VALUES ('res_attached', 'ctx_attached', 'ctx_attached', ?, 'term_attached')`
      )
      .run(A)
    expect(refusal(() => start(db, { runId: one, exclusive: true }))).toMatchObject({
      code: 'workspace_reserved',
      data: { dispatchId: 'ctx_attached' }
    })
    db.db
      .prepare(
        `UPDATE worker_terminal_resources SET ownership_state = 'released', release_state = 'released' WHERE id = ?`
      )
      .run('res_attached')
    expect(start(db, { runId: one, exclusive: true }).worker.state).toBe('starting')
  })

  it('holds a workspace a start creates from the moment its id is published', () => {
    const db = open()
    const one = run(db, 'one')
    const two = run(db, 'two')
    const creating = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskSpec: 'make a workspace',
      taskRunId: one,
      startOptions: { worktree: 'new-top-level', resolvedWorktreeId: null },
      workspaceAdmission: { exclusive: false },
      runtimeEpoch: 'runtime-1'
    })
    recordCreatedWorkspace(db, creating.dispatch.id, B)
    // A shared start is seen too: an exclusive one may not join it.
    expect(refusal(() => start(db, { runId: two, worktreeId: B, exclusive: true }))).toMatchObject({
      code: 'workspace_reserved',
      data: { dispatchId: creating.dispatch.id }
    })
  })

  it('refuses an exclusive start beside a shared worker, and leaves shared starts as they are', () => {
    const db = open()
    const one = run(db, 'one')
    const two = run(db, 'two')
    const shared = start(db, { runId: one })
    expect(start(db, { runId: two }).worker.state).toBe('starting')
    expect(refusal(() => start(db, { runId: two, exclusive: true }))).toMatchObject({
      code: 'workspace_reserved',
      data: { dispatchId: shared.dispatch.id }
    })
  })

  it('keeps the workspace for a worker across a restart and its resume', () => {
    const dir = mkdtempSync(path.join(os.tmpdir(), 'orca-exclusive-workspace-'))
    dirs.push(dir)
    const file = path.join(dir, 'orchestration.db')
    let db = open(file)
    const one = run(db, 'one')
    const two = run(db, 'two')
    const resumed = start(db, { runId: one, exclusive: true })
    const resourceId = placeReady(db, resumed.dispatch.id)
    recordWorkerResumeSession(db, resourceId, {
      paneKey: 'tab_lost:leaf_lost',
      processIncarnation: 'lost',
      connectionId: null,
      agent: 'claude',
      providerSession: {
        key: 'session_id',
        id: 'claude-session',
        transcriptPath: '/tmp/none.jsonl'
      },
      observedAt: 0
    })
    const cut = start(db, { runId: one, worktreeId: B, exclusive: true })

    db.close()
    opened.splice(opened.indexOf(db), 1)
    db = open(file)
    expect(settleRestartCutWorkerStart(db, cut.dispatch.id, 'runtime-2')?.state).toBe(
      'start_unknown'
    )
    expect(refusal(() => start(db, { runId: two, worktreeId: B }))).toMatchObject({
      code: 'workspace_reserved',
      data: { dispatchId: cut.dispatch.id }
    })

    expect(claimWorkerRestartResume(db, resumed.dispatch.id)?.worktreeId).toBe(A)
    expect(refusal(() => start(db, { runId: two }))).toMatchObject({ code: 'workspace_reserved' })
    expect(
      rebindRestartedWorkerTerminal(db, {
        dispatchId: resumed.dispatch.id,
        handle: 'term_resumed',
        paneKey: 'tab_resumed:leaf_resumed',
        processIncarnation: 'pty-resumed:00000000-0000-4000-8000-000000000099'
      })
    ).toBe(true)
    expect(refusal(() => start(db, { runId: two }))).toMatchObject({
      code: 'workspace_reserved',
      data: { dispatchId: resumed.dispatch.id }
    })

    fail(db, resumed.task.id, resumed.dispatch.id)
    release(db, resumed.dispatch.id)
    expect(start(db, { runId: two, exclusive: true }).worker.state).toBe('starting')
  })
})
