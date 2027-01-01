import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeWorktreeAgentSource } from '../../../../../workspaces/process-listing/runtime-worktree-agent-source'
import { attachRuntimeWorktreeAgentRows } from '../../../../../workspaces/process-listing/runtime-worktree-agent-rows'
import { runtimeWorktreePsRowKey } from '../../../../../workspaces/process-listing/runtime-worktree-summary-paths'
import { getFollowUpDispatch } from '../../../../../orchestration/db/dispatch-context/worker-follow-up-lineage'
import { RuntimeAgentOrchestrationProjection } from '../../../../../orchestration/crew/runtime-agent-orchestration-projection'
import {
  coordinatorPaneKey,
  createWorkerReleaseFixture,
  workerPaneKey,
  type WorkerReleaseFixture
} from '../release/worker-release.test-fixture'

const WORKTREE_ID = 'repo::worktree'
const ENTRY_STARTED_AT = 1_700_000_000_000

const openFixtures: WorkerReleaseFixture[] = []

afterEach(() => {
  for (const fixture of openFixtures.splice(0)) {
    fixture.db.close()
  }
  vi.restoreAllMocks()
})

function fixtureWithProjection(): {
  fixture: WorkerReleaseFixture
  projection: RuntimeAgentOrchestrationProjection
} {
  const fixture = createWorkerReleaseFixture()
  openFixtures.push(fixture)
  const projection = new RuntimeAgentOrchestrationProjection({
    getDb: () => fixture.db,
    getLeaves: () => [],
    getPtys: () => [],
    paneOf: () => ({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 }),
    issueLeafHandle: () => '',
    issuePtyHandle: () => '',
    makePaneKey: () => '',
    getWorktreeId: (handle) =>
      handle === 'term_worker' || handle === 'term_coord' ? WORKTREE_ID : null,
    getHandleForPaneKey: (paneKey) =>
      paneKey === workerPaneKey
        ? 'term_worker'
        : paneKey === coordinatorPaneKey
          ? 'term_coord'
          : null,
    getPaneKey: (handle) =>
      handle === 'term_worker'
        ? workerPaneKey
        : handle === 'term_coord'
          ? coordinatorPaneKey
          : null,
    getDispatchAuthority: () => null,
    getAgentStatusSnapshot: () => [],
    getSessionRecords: () => null
  })
  return { fixture, projection }
}

function psSummary(): RuntimeWorktreePsSummary {
  return {
    worktreeId: WORKTREE_ID,
    repoId: 'repo',
    repo: 'orca',
    path: '/work/probe',
    branch: 'refs/heads/feat/agent-rows',
    isArchived: false,
    isMainWorktree: false,
    hasHostSidebarActivity: false,
    parentWorktreeId: null,
    childWorktreeIds: [],
    displayName: 'probe',
    workspaceStatus: 'todo',
    sortOrder: 0,
    linkedIssue: null,
    linkedPR: null,
    linkedLinearIssue: null,
    linkedGitLabMR: null,
    linkedGitLabIssue: null,
    comment: '',
    isPinned: false,
    isActive: false,
    unread: false,
    liveTerminalCount: 0,
    hasAttachedPty: false,
    unverifiableTerminalCount: 0,
    lastOutputAt: null,
    preview: '',
    status: 'active',
    agents: []
  }
}

function workerSource(): RuntimeWorktreeAgentSource {
  const status: AgentStatusIpcPayload = {
    paneKey: workerPaneKey,
    connectionId: null,
    receivedAt: ENTRY_STARTED_AT,
    stateStartedAt: ENTRY_STARTED_AT,
    state: 'done',
    prompt: '',
    agentType: 'claude'
  }
  return {
    paneKey: workerPaneKey,
    terminalHandle: 'term_worker',
    status,
    connectionId: null,
    state: 'done',
    agentType: 'claude',
    prompt: '',
    lastAssistantMessage: null,
    toolName: null,
    toolInput: null,
    interrupted: false,
    stateStartedAt: ENTRY_STARTED_AT,
    updatedAt: ENTRY_STARTED_AT,
    worktreeId: WORKTREE_ID
  }
}

async function startTask(
  fixture: WorkerReleaseFixture,
  spec: string,
  kind?: 'worker' | 'reviewer'
): Promise<{ taskId: string; dispatchId: string }> {
  const task = fixture.db.tasks.createTask({ runId: fixture.activeRunId, spec })
  const receipt: unknown = await fixture.call('orchestration.workerStart', {
    task: task.id,
    from: 'term_coord',
    agent: 'codex',
    ...(kind ? { kind } : {})
  })
  expect(receipt).toMatchObject({ state: 'ready' })
  if (typeof receipt !== 'object' || receipt === null || !('dispatchId' in receipt)) {
    throw new Error('worker start returned no dispatch id')
  }
  return { taskId: task.id, dispatchId: String(receipt.dispatchId) }
}

function attachProjectedRow(
  fixture: WorkerReleaseFixture,
  projection: RuntimeAgentOrchestrationProjection
): RuntimeWorktreePsSummary {
  const context = projection.getForHandle('term_worker', fixture.db, {
    paneKey: workerPaneKey,
    deferAttention: true
  })
  expect(context).toBeDefined()
  const summary = psSummary()
  const source = workerSource()
  attachRuntimeWorktreeAgentRows({
    summaries: new Map([[runtimeWorktreePsRowKey(summary), summary]]),
    rowSources: new Map([[source.paneKey, source]]),
    terminalTitleEvidenceByRow: new Map(),
    orchestrationByPaneKey: { [workerPaneKey]: context! },
    getSummary: (worktreeId) => (worktreeId === WORKTREE_ID ? summary : null)
  })
  return summary
}

function pendingAcceptedReceipt(fixture: WorkerReleaseFixture, requestId: string): unknown {
  const row: unknown = fixture.db.db
    .prepare('SELECT receipt FROM mutation_receipts WHERE request_id = ?')
    .get(requestId)
  if (
    typeof row !== 'object' ||
    row === null ||
    !('receipt' in row) ||
    typeof row.receipt !== 'string'
  ) {
    throw new Error('pending mutation receipt not found')
  }
  return JSON.parse(row.receipt)
}

it('persists worker-start --kind reviewer and projects it into a reviewer worktree ps row', async () => {
  const { fixture, projection } = fixtureWithProjection()
  const { taskId, dispatchId } = await startTask(fixture, 'Review the redirect fix', 'reviewer')

  expect(fixture.db.tasks.getTask(taskId)?.kind).toBe('reviewer')
  const context = projection.getForHandle('term_worker', fixture.db, {
    paneKey: workerPaneKey,
    deferAttention: true
  })
  expect(context).toMatchObject({
    taskId,
    dispatchId,
    kind: 'reviewer',
    taskTitle: 'Review the redirect fix'
  })

  const summary = attachProjectedRow(fixture, projection)
  expect(summary.agents).toHaveLength(1)
  expect(summary.agents[0]).toMatchObject({
    paneKey: workerPaneKey,
    kind: 'reviewer',
    dispatchId,
    taskTitle: 'Review the redirect fix'
  })
})

it('keeps an unmarked worker start as a worker through projection and row fallback', async () => {
  const { fixture, projection } = fixtureWithProjection()
  const { taskId, dispatchId } = await startTask(fixture, 'Ship the schema fields')

  expect(fixture.db.tasks.getTask(taskId)?.kind).toBeNull()
  const context = projection.getForHandle('term_worker', fixture.db, {
    paneKey: workerPaneKey,
    deferAttention: true
  })
  expect(context).not.toHaveProperty('kind')
  expect(context).toMatchObject({
    taskId,
    dispatchId,
    taskTitle: 'Ship the schema fields'
  })

  const summary = attachProjectedRow(fixture, projection)
  expect(summary.agents[0]).toMatchObject({
    kind: 'worker',
    dispatchId,
    taskTitle: 'Ship the schema fields'
  })
})

it('keeps a reviewer role on the Task and row for a send follow-up of a settled reviewer', async () => {
  const { fixture, projection } = fixtureWithProjection()
  const { taskId, dispatchId } = await startTask(fixture, 'Review the redirect fix', 'reviewer')
  await fixture.call('orchestration.send', {
    from: 'term_worker',
    subject: 'Completed',
    type: 'worker_done',
    payload: JSON.stringify({ taskId, dispatchId, outcome: 'succeeded' })
  })
  await fixture.call('orchestration.send', {
    from: 'term_coord',
    to: `dispatch:${dispatchId}`,
    subject: 'Follow up',
    body: 'Please confirm the redirect fix.'
  })

  const followUp = getFollowUpDispatch(fixture.db, dispatchId)
  expect(followUp).toBeDefined()
  expect(fixture.db.tasks.getTask(followUp!.task_id)?.kind).toBe('reviewer')
  const summary = attachProjectedRow(fixture, projection)
  expect(summary.agents[0]).toMatchObject({
    kind: 'reviewer',
    dispatchId: followUp!.id,
    taskTitle: 'Follow up'
  })
})

it('keeps a reviewer role on the Task and row through settled follow-through', async () => {
  const { fixture, projection } = fixtureWithProjection()
  const { taskId, dispatchId } = await startTask(fixture, 'Review the redirect fix', 'reviewer')
  fixture.db.messages.insertMessage({
    from: 'term_coord',
    to: `dispatch:${dispatchId}`,
    subject: 'Also',
    body: 'Check the redirect status.',
    runId: fixture.activeRunId
  })
  await fixture.call('orchestration.send', {
    from: 'term_worker',
    subject: 'Completed',
    type: 'worker_done',
    payload: JSON.stringify({ taskId, dispatchId, outcome: 'succeeded' })
  })

  await vi.waitFor(() => expect(getFollowUpDispatch(fixture.db, dispatchId)).toBeDefined())
  const followUp = getFollowUpDispatch(fixture.db, dispatchId)!
  await vi.waitFor(() => {
    expect(fixture.db.workerDispatches.getWorkerDispatch(followUp.id)?.state).toBe('ready')
    expect(fixture.db.dispatches.getDispatchContextById(followUp.id)?.assignee_handle).toBe(
      'term_worker'
    )
  })
  expect(fixture.db.tasks.getTask(followUp.task_id)?.kind).toBe('reviewer')
  const summary = attachProjectedRow(fixture, projection)
  expect(summary.agents[0]).toMatchObject({ kind: 'reviewer', dispatchId: followUp.id })
})

it('records the synchronized Task role in the pending acceptance receipt', () => {
  const fixture = createWorkerReleaseFixture()
  openFixtures.push(fixture)

  const changed = fixture.db.tasks.createTask({
    runId: fixture.activeRunId,
    spec: 'Review the redirect fix',
    kind: 'reviewer'
  })
  const started = fixture.db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: changed.id,
    taskKind: 'worker',
    startOptions: {},
    mutationReceipt: {
      callerFingerprint: 'fp_accept',
      requestId: 'req_accept_kind_change',
      method: 'orchestration.workerStart',
      payloadHash: 'hash_accept_kind_change'
    }
  })
  expect(fixture.db.tasks.getTask(changed.id)?.kind).toBe('worker')
  expect(pendingAcceptedReceipt(fixture, 'req_accept_kind_change')).toEqual({
    accepted: { taskId: changed.id, dispatchId: started.dispatch.id, kind: 'worker' }
  })

  const unmarked = fixture.db.tasks.createTask({
    runId: fixture.activeRunId,
    spec: 'Review the follow-up fix'
  })
  const assigned = fixture.db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: unmarked.id,
    taskKind: 'reviewer',
    startOptions: {},
    mutationReceipt: {
      callerFingerprint: 'fp_accept',
      requestId: 'req_accept_kind_assign',
      method: 'orchestration.workerStart',
      payloadHash: 'hash_accept_kind_assign'
    }
  })
  expect(fixture.db.tasks.getTask(unmarked.id)?.kind).toBe('reviewer')
  expect(pendingAcceptedReceipt(fixture, 'req_accept_kind_assign')).toEqual({
    accepted: { taskId: unmarked.id, dispatchId: assigned.dispatch.id, kind: 'reviewer' }
  })
})
