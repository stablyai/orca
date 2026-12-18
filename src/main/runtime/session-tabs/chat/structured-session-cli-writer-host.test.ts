import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import { isAgentSessionCreateAdmissionRefusal } from '../../../../shared/agent-session/failures/agent-session-definitive-refusal'
import { isAgentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import { OrcaRuntimeService } from '../../orca-runtime'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { claimTerminalForRemoteAttach } from '../../orchestration/db/worker-dispatch/worker-terminal-claim'

const WORKTREE_ID = 'repo::/wt'
const LEAF_ID = '11111111-1111-4111-8111-111111111111'
const SIBLING_LEAF_ID = '22222222-2222-4222-8222-222222222222'
const PANE_KEY = `tab-worker:${LEAF_ID}`
const SIBLING_PANE_KEY = `tab-worker:${SIBLING_LEAF_ID}`

class TestCliWriterRuntime extends OrcaRuntimeService {
  rows: AgentStatusIpcPayload[] = []
  existingDb: OrchestrationDb | null = null
  dbReads = 0

  override getExistingOrchestrationDbForReceipts(): OrchestrationDb | null {
    this.dbReads += 1
    return this.existingDb
  }

  override getAgentProviderSessionRows(): AgentStatusIpcPayload[] {
    return this.rows
  }

  async bindWorkerPty(ptyId: string, tabId: string, leafId: string): Promise<string> {
    this.registerPty(ptyId, WORKTREE_ID, null, { tabId, leafId })
    await this.syncWindowGraph(1, {
      tabs: [
        {
          tabId,
          worktreeId: WORKTREE_ID,
          title: 'Antigravity',
          activeLeafId: leafId,
          layout: { type: 'leaf', leafId }
        }
      ],
      leaves: [{ tabId, leafId, worktreeId: WORKTREE_ID, ptyId, paneRuntimeId: 1 }]
    })
    const pty = this.ptysById.get(ptyId)!
    return this.issuePtyHandle(pty)
  }
}

function makeCliRow(overrides: Partial<AgentStatusIpcPayload> = {}): AgentStatusIpcPayload {
  return {
    paneKey: PANE_KEY,
    tabId: 'tab-worker',
    worktreeId: WORKTREE_ID,
    connectionId: null,
    state: 'working',
    stateStartedAt: 1,
    prompt: 'Run task',
    receivedAt: 1,
    agentType: 'antigravity',
    providerSession: { key: 'session_id', id: 'conv-1' },
    ...overrides
  }
}

async function expectWorkerTaskOpenRefusal(run: () => Promise<void>): Promise<void> {
  const error = await run().then(
    () => null,
    (caught: unknown) => caught
  )
  expect(isAgentSessionRefusalError(error)).toBe(true)
  if (!isAgentSessionRefusalError(error)) {
    throw new Error('expected AgentSessionRefusalError')
  }
  expect(error.refusal).toMatchObject({
    code: 'agent_session_operation_invalid',
    details: { reason: 'workerTaskOpen' }
  })
  expect(isAgentSessionCreateAdmissionRefusal(error.refusal)).toBe(true)
}

describe('structured adoption refuses active terminal orchestration workers', () => {
  let dir: string
  let db: OrchestrationDb
  let runtime: TestCliWriterRuntime

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'orca-cli-writer-worker-'))
    db = new OrchestrationDb(join(dir, 'orchestration.db'))
    runtime = new TestCliWriterRuntime()
    runtime.existingDb = db
  })

  afterEach(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })

  it('refuses closing, split-sibling, and non-closing adoption while a local Dispatch is open, then admits once settled', async () => {
    const handle = await runtime.bindWorkerPty('pty-worker', 'tab-worker', LEAF_ID)
    runtime.rows = [makeCliRow()]
    const run = db.createRun({
      objective: 'test',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'work' })
    const dispatch = db.createDispatchContext({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      assigneeHandle: handle,
      assigneePaneKey: PANE_KEY
    })

    // Unrelated acquire with no closing panes and no matching CLI row must not touch the DB.
    await expect(
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-unrelated')
    ).resolves.toBeUndefined()
    expect(runtime.dbReads).toBe(0)

    // Direct Continue in chat on the worker pane.
    await expectWorkerTaskOpenRefusal(() =>
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1', [PANE_KEY])
    )
    // Split-tab sibling: conv-2 is only on the non-worker sibling, so only closingPaneKeys catches PANE_KEY.
    runtime.rows = [
      makeCliRow({
        paneKey: SIBLING_PANE_KEY,
        providerSession: { key: 'session_id', id: 'conv-2' }
      })
    ]
    await expectWorkerTaskOpenRefusal(() =>
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-2', [
        SIBLING_PANE_KEY,
        PANE_KEY
      ])
    )
    // Session History / create-time adoption without closingPaneKeys.
    runtime.rows = [makeCliRow()]
    await expectWorkerTaskOpenRefusal(() =>
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1')
    )
    // Structured host rows are not CLI writers and are ignored.
    runtime.rows = [makeCliRow({ structuredHost: 'owned' })]
    await expect(
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1')
    ).resolves.toBeUndefined()

    // Once the Dispatch settles, Continue in chat is admitted again.
    runtime.rows = [makeCliRow()]
    db.completeDispatch(dispatch.id)
    await expect(
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1', [PANE_KEY])
    ).resolves.toBeUndefined()
  })

  it('refuses Continue in chat while a starting worker claims a reused terminal before authority attaches', async () => {
    const handle = await runtime.bindWorkerPty('pty-reused', 'tab-worker', LEAF_ID)
    runtime.rows = [makeCliRow()]
    const run = db.createRun({
      objective: 'reuse',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'work' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      runtimeEpoch: runtime.getRuntimeId(),
      startOptions: { terminal: handle }
    })

    await expectWorkerTaskOpenRefusal(() =>
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1', [PANE_KEY])
    )
    await expectWorkerTaskOpenRefusal(() =>
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1')
    )

    db.failWorkerStart(dispatch.id, 'agent_readiness', 'timed out')
    await expect(
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1', [PANE_KEY])
    ).resolves.toBeUndefined()
  })

  it('refuses Continue in chat while a freshly created worker terminal sits at awaiting_agent before assignee binding', async () => {
    const handle = await runtime.bindWorkerPty('pty-fresh', 'tab-worker', LEAF_ID)
    runtime.rows = [makeCliRow()]
    const run = db.createRun({
      objective: 'fresh-start',
      coordinatorHandle: null,
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'work' })
    const { dispatch } = db.createStartingWorkerDispatch({
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER,
      taskId: task.id,
      runtimeEpoch: runtime.getRuntimeId(),
      startOptions: {}
    })
    // Matches local-worker-start before bindTerminal(): custody + awaiting_agent stage, assignee_handle still null.
    db.recordCreatedWorkerTerminalCustody({
      dispatchId: dispatch.id,
      handle,
      paneKey: PANE_KEY,
      processIncarnation: 'pty-fresh:inc-1',
      worktreeId: WORKTREE_ID
    })
    db.recordWorkerStage({
      dispatchId: dispatch.id,
      stage: 'awaiting_agent',
      terminalHandle: handle
    })

    await expectWorkerTaskOpenRefusal(() =>
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1', [PANE_KEY])
    )
    await expectWorkerTaskOpenRefusal(() =>
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1')
    )

    db.failWorkerStart(dispatch.id, 'agent_readiness', 'timed out')
    await expect(
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1', [PANE_KEY])
    ).resolves.toBeUndefined()
  })

  it('refuses Continue in chat on a paired-server worker (starting or attached), then admits once released', async () => {
    const handle = await runtime.bindWorkerPty('pty-remote', 'tab-worker', LEAF_ID)
    runtime.rows = [makeCliRow()]
    const releaseStartClaim = claimTerminalForRemoteAttach(db, handle, runtime, {
      dispatchId: 'ctx_remote_starting',
      taskId: 'task-remote-starting'
    })
    await expectWorkerTaskOpenRefusal(() =>
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1', [PANE_KEY])
    )
    releaseStartClaim()

    const dispatchId = 'ctx_remote_worker'
    db.createRemoteDispatchAttachment({
      runId: 'run-home',
      dispatchId,
      taskId: 'task-remote',
      homePeerFingerprint: 'home_peer',
      protocolVersion: 3,
      runtimeEpoch: 'worker_epoch',
      mutationReceipt: {
        callerFingerprint: 'home_peer',
        requestId: 'attach_1',
        method: 'orchestration.federationAttachStart',
        payloadHash: 'hash_1'
      }
    })
    db.prepareRemoteAttachmentAuthority({
      dispatchId,
      paneKey: PANE_KEY,
      processIncarnation: 'pty-remote:inc-1',
      worktreeId: WORKTREE_ID,
      terminalHandle: handle,
      setupState: 'ready',
      effects: []
    })
    db.recordRemoteAttachmentStage({ dispatchId, stage: 'input_accepted', state: 'ready' })

    await expectWorkerTaskOpenRefusal(() =>
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1', [PANE_KEY])
    )
    await expectWorkerTaskOpenRefusal(() =>
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1')
    )

    db.beginRemoteAttachmentStop(dispatchId)
    db.settleRemoteAttachmentStop(dispatchId)
    await expect(
      runtime.assertStructuredAdoptionTerminalWritersExited('antigravity', 'conv-1', [PANE_KEY])
    ).resolves.toBeUndefined()
  })
})
