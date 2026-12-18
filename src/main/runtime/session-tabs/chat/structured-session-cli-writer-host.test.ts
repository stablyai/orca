import { afterEach, describe, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { AgentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { mailboxLayoutStore } from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-layout-store.test-fixture'
import { registerBoundPty } from '../../terminal/layout/bind-first-pane.test-fixture'
import { OrcaRuntimeService } from '../../orca-runtime'

const WORKTREE_ID = 'repo-mailbox::/tmp/mailbox'
const WORKER_TAB = 'tab-worker'
const WORKER_LEAF = '11111111-1111-4111-8111-111111111111'
const WORKER_PANE = `${WORKER_TAB}:${WORKER_LEAF}`
const SIBLING_PANE = `${WORKER_TAB}:22222222-2222-4222-8222-222222222222`
const WORKER_PTY = 'pty-worker'
const WORKER_INCARNATION = 'inc-worker-1'
const SESSION_ID = 'agy-conv-1'

const FIXED_NOW = 1_700_000_000_000

let db: OrchestrationDb | undefined

afterEach(() => {
  db?.close()
  db = undefined
})

function setupRuntimeWithWorkerPty(
  incarnationId = WORKER_INCARNATION,
  providerRows: AgentStatusIpcPayload[] = []
) {
  db = new OrchestrationDb(':memory:')
  const runtime = new OrcaRuntimeService(mailboxLayoutStore(), undefined, {
    getAgentProviderSessionSnapshot: () => providerRows
  })
  runtime.setOrchestrationDb(db)
  registerBoundPty(runtime, WORKER_PTY, WORKTREE_ID, null, {
    tabId: WORKER_TAB,
    leafId: WORKER_LEAF,
    incarnationId
  })
  const handle = runtime.getTerminalHandleForPaneKey(WORKER_PANE)
  if (!handle) {
    throw new Error('expected terminal handle for worker pane')
  }
  return { db, runtime, handle }
}

function createLocalActiveWorker(
  orchestrationDb: OrchestrationDb,
  handle: string,
  paneKey = WORKER_PANE
) {
  const run = orchestrationDb.createRun({
    objective: 'test run',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: 'tab-coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  })
  const task = orchestrationDb.createTask({ spec: 'worker task', runId: run.id })
  const { dispatch } = orchestrationDb.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 5,
    taskId: task.id,
    startOptions: { topology: 'current', agent: 'antigravity' }
  })
  orchestrationDb.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle,
    paneKey,
    processIncarnation: WORKER_INCARNATION,
    worktreeId: WORKTREE_ID,
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'created'
  })
  orchestrationDb.markWorkerDispatchReady(dispatch.id)
  return dispatch.id
}

function createRemoteActiveWorker(
  orchestrationDb: OrchestrationDb,
  handle: string,
  paneKey = WORKER_PANE,
  processIncarnation = WORKER_INCARNATION
) {
  const dispatchId = 'dispatch-remote-1'
  orchestrationDb.createRemoteDispatchAttachment({
    dispatchId,
    taskId: 'task-remote-1',
    homePeerFingerprint: 'peer-home',
    protocolVersion: 99,
    runtimeEpoch: 'epoch-1',
    mutationReceipt: {
      callerFingerprint: 'peer-home',
      requestId: 'req-1',
      method: 'attach',
      payloadHash: 'hash-1'
    }
  })
  orchestrationDb.prepareRemoteAttachmentAuthority({
    dispatchId,
    paneKey,
    processIncarnation,
    worktreeId: WORKTREE_ID,
    terminalHandle: handle,
    setupState: 'not_applicable',
    effects: []
  })
  orchestrationDb.markRemoteAttachmentReady(dispatchId)
  return dispatchId
}

async function expectWorkerTaskOpen(promise: Promise<unknown>) {
  try {
    await promise
    expect.unreachable('expected workerTaskOpen refusal')
  } catch (error) {
    if (!(error instanceof AgentSessionRefusalError)) {
      throw error
    }
    expect(error.refusal).toMatchObject({
      code: 'agent_session_operation_invalid',
      details: { reason: 'workerTaskOpen' }
    })
  }
}

describe('assertStructuredAdoptionTerminalWritersExited active worker guard', () => {
  it('refuses adoption while a closing, source, or matching pane holds an active local Dispatch and admits once settled', async () => {
    const {
      db: orchestrationDb,
      runtime,
      handle
    } = setupRuntimeWithWorkerPty(WORKER_INCARNATION, [
      {
        state: 'done',
        prompt: '',
        agentType: 'antigravity',
        paneKey: WORKER_PANE,
        worktreeId: WORKTREE_ID,
        connectionId: null,
        stateStartedAt: FIXED_NOW,
        receivedAt: FIXED_NOW,
        providerSession: { key: 'session_id', id: SESSION_ID }
      }
    ])
    const dispatchId = createLocalActiveWorker(orchestrationDb, handle)

    await expectWorkerTaskOpen(
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', SESSION_ID, [
        SIBLING_PANE,
        WORKER_PANE
      ])
    )
    await expectWorkerTaskOpen(
      runtime.assertStructuredAdoptionTerminalWritersExited(
        'antigravity',
        SESSION_ID,
        undefined,
        WORKER_PANE
      )
    )
    await expectWorkerTaskOpen(
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', SESSION_ID)
    )

    orchestrationDb.completeDispatch(dispatchId)
    await expect(
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', SESSION_ID, [
        WORKER_PANE
      ])
    ).resolves.toBeUndefined()
  })

  it('refuses closing an active remote worker attachment and ignores a stale incarnation after respawn', async () => {
    const active = setupRuntimeWithWorkerPty(WORKER_INCARNATION)
    const activeIncarnation = active.runtime.getTerminalProcessIncarnation(active.handle)
    if (!activeIncarnation) {
      throw new Error('expected process incarnation for active worker handle')
    }
    createRemoteActiveWorker(active.db, active.handle, WORKER_PANE, activeIncarnation)
    await expectWorkerTaskOpen(
      active.runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', SESSION_ID, [
        WORKER_PANE
      ])
    )
    active.db.close()

    const respawned = setupRuntimeWithWorkerPty('inc-worker-2')
    createRemoteActiveWorker(respawned.db, respawned.handle, WORKER_PANE, activeIncarnation)
    await expect(
      respawned.runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', SESSION_ID, [
        WORKER_PANE
      ])
    ).resolves.toBeUndefined()
  })

  it('skips orchestration DB lookup when no closing, source, or matching CLI pane needs inspection', async () => {
    const unrelatedRows: AgentStatusIpcPayload[] = Array.from({ length: 100 }, (_, index) => ({
      state: 'done',
      prompt: '',
      agentType: 'antigravity',
      paneKey: `tab-other-${index}:33333333-3333-4333-8333-333333333333`,
      worktreeId: WORKTREE_ID,
      connectionId: null,
      stateStartedAt: FIXED_NOW,
      receivedAt: FIXED_NOW,
      providerSession: { key: 'session_id', id: `other-conv-${index}` }
    }))
    const { runtime } = setupRuntimeWithWorkerPty(WORKER_INCARNATION, unrelatedRows)
    const dbRead = vi.spyOn(runtime, 'getExistingOrchestrationDb')

    await expect(
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', SESSION_ID)
    ).resolves.toBeUndefined()
    expect(dbRead).not.toHaveBeenCalled()
  })
})
