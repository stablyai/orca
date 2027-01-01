import { afterEach, expect, it, vi } from 'vitest'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { RuntimeWorktreePsSummary } from '#shared/worktree/catalog/runtime-worktree-contracts'
import type { RuntimeWorktreeAgentSource } from '../../../../../workspaces/process-listing/runtime-worktree-agent-source'
import { attachRuntimeWorktreeAgentRows } from '../../../../../workspaces/process-listing/runtime-worktree-agent-rows'
import { runtimeWorktreePsRowKey } from '../../../../../workspaces/process-listing/runtime-worktree-summary-paths'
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
