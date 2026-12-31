import { afterEach, describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { AgentSessionRefusalError } from '#shared/agent-session/failures/agent-session-wire-refusals'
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
  runtime.parts.crew.setOrchestrationDb(db)
  registerBoundPty(runtime, WORKER_PTY, WORKTREE_ID, null, {
    tabId: WORKER_TAB,
    leafId: WORKER_LEAF,
    incarnationId
  })
  const handle = runtime.parts.records.getTerminalHandleForPaneKey(WORKER_PANE)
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
  const run = orchestrationDb.runs.createRun({
    objective: 'test run',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: 'tab-coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
  })
  const task = orchestrationDb.tasks.createTask({ spec: 'worker task', runId: run.id })
  const { dispatch } = orchestrationDb.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 5,
    taskId: task.id,
    startOptions: { topology: 'current', agent: 'antigravity' }
  })
  orchestrationDb.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle,
    paneKey,
    processIncarnation: WORKER_INCARNATION,
    worktreeId: WORKTREE_ID,
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'created'
  })
  orchestrationDb.workerDispatches.markWorkerDispatchReady(dispatch.id)
  return dispatch.id
}

function createRemoteActiveWorker(
  orchestrationDb: OrchestrationDb,
  handle: string,
  paneKey = WORKER_PANE,
  processIncarnation = WORKER_INCARNATION
) {
  const dispatchId = 'dispatch-remote-1'
  orchestrationDb.remoteAttachments.createRemoteDispatchAttachment({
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
  orchestrationDb.remoteAuthority.prepareRemoteAttachmentAuthority({
    dispatchId,
    paneKey,
    processIncarnation,
    worktreeId: WORKTREE_ID,
    terminalHandle: handle,
    setupState: 'not_applicable',
    effects: []
  })
  orchestrationDb.remoteAuthority.markRemoteAttachmentReady(dispatchId)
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

describe('assertAdoptionWritersExited active worker guard', () => {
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
      runtime.parts.chatHost.cliWriterGuard.assertAdoptionWritersExited('antigravity', SESSION_ID, [
        SIBLING_PANE,
        WORKER_PANE
      ])
    )
    await expectWorkerTaskOpen(
      runtime.parts.chatHost.cliWriterGuard.assertAdoptionWritersExited(
        'antigravity',
        SESSION_ID,
        undefined,
        WORKER_PANE
      )
    )
    await expectWorkerTaskOpen(
      runtime.parts.chatHost.cliWriterGuard.assertAdoptionWritersExited('antigravity', SESSION_ID)
    )

    orchestrationDb.dispatchCompletion.completeDispatch(dispatchId)
    await expect(
      runtime.parts.chatHost.cliWriterGuard.assertAdoptionWritersExited('antigravity', SESSION_ID, [
        WORKER_PANE
      ])
    ).resolves.toBeUndefined()
  })

  it('refuses closing an active remote worker attachment and ignores a stale incarnation after respawn', async () => {
    const active = setupRuntimeWithWorkerPty(WORKER_INCARNATION)
    const activeIncarnation = active.runtime.parts.records.getTerminalProcessIncarnation(
      active.handle
    )
    if (!activeIncarnation) {
      throw new Error('expected process incarnation for active worker handle')
    }
    createRemoteActiveWorker(active.db, active.handle, WORKER_PANE, activeIncarnation)
    await expectWorkerTaskOpen(
      active.runtime.parts.chatHost.cliWriterGuard.assertAdoptionWritersExited(
        'antigravity',
        SESSION_ID,
        [WORKER_PANE]
      )
    )
    active.db.close()

    const respawned = setupRuntimeWithWorkerPty('inc-worker-2')
    createRemoteActiveWorker(respawned.db, respawned.handle, WORKER_PANE, activeIncarnation)
    await expect(
      respawned.runtime.parts.chatHost.cliWriterGuard.assertAdoptionWritersExited(
        'antigravity',
        SESSION_ID,
        [WORKER_PANE]
      )
    ).resolves.toBeUndefined()
  })
})
