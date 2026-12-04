import { afterEach, expect, it, vi } from 'vitest'
import { makePaneKey } from '../../../../../../../../shared/workspace-layout/stable-pane-id'
import { makeRepo } from '../../../../../../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../../../../../../orca-runtime'
import { AgentOrchestrationGraphRevision } from '../../../../../../orchestration/crew/agent-orchestration-graph-revision'
import { createOrchestrationReplyInputs } from '../../../../../../orchestration/crew/orchestration-reply-inputs'
import { RuntimeAgentOrchestrationProjection } from '../../../../../../orchestration/crew/runtime-agent-orchestration-projection'
import { OrchestrationDb } from '../../../../../../orchestration/db/orchestration-db'
import { readLiveWorkerWorktrees } from '../../../../../../orchestration/db/worker-dispatch/live-workers-by-worktree'
import { createWorkerWorktree } from './worker-worktree-creation'

afterEach(() => {
  vi.useRealTimers()
})

// #54943: publishing a checkout for the removal guard must not trigger another orchestration refresh.
it('publishes a retry checkout without rebuilding the warm projection', async () => {
  vi.useFakeTimers({ toFake: ['Date', 'setTimeout', 'clearTimeout'] })
  const db = new OrchestrationDb(':memory:')
  const runtime = new OrcaRuntimeService(null)
  runtime.setOrchestrationDb(db)
  let notices = 0
  const unsubscribe = runtime.onClientEvent((event) => {
    if (event.type === 'agentOrchestrationChanged') {
      notices++
    }
  })
  try {
    const repo = makeRepo({ id: 'repo' })
    const task = db.createTask({ runId: 'run_legacy_local', spec: 'Create a worktree' })
    const start = {
      taskId: task.id,
      startOptions: { worktree: 'new-top-level' },
      creator: { kind: 'system' } as const,
      maxDepth: 1
    }
    const failed = db.createStartingWorkerDispatch(start).dispatch
    const handle = 'term_failed'
    const pane = makePaneKey('failed-tab', '22222222-2222-4222-8222-222222222222')
    const priorWorktreeId = 'repo::/failed'
    db.prepareStartingWorkerAuthority({
      dispatchId: failed.id,
      handle,
      paneKey: pane,
      processIncarnation: 'failed-process',
      worktreeId: priorWorktreeId,
      effects: [],
      setupState: 'not_applicable'
    })
    db.failWorkerStart(failed.id, 'agent_readiness', 'Fixture failed before retrying')
    const { dispatch } = db.createStartingWorkerDispatch({ ...start, retryOf: failed.id })
    const sources = {
      getDb: () => db,
      getSessionRecords: () => null
    }
    const projection = new RuntimeAgentOrchestrationProjection({
      ...sources,
      getLeaves: () => [],
      getPtys: () => [],
      paneOf: () => ({ tabId: null, paneKey: null, recordedAtGraphSequence: 0 }),
      issueLeafHandle: () => '',
      issuePtyHandle: () => '',
      makePaneKey: () => '',
      getWorktreeId: (candidate) => (candidate === handle ? priorWorktreeId : null),
      getHandleForPaneKey: (candidate) => (candidate === pane ? handle : null),
      getPaneKey: (candidate) => (candidate === handle ? pane : null),
      getDispatchAuthority: () => null,
      getAgentStatusSnapshot: () => []
    })
    const builds = vi.spyOn(projection, 'buildByPaneKey')
    const graph = new AgentOrchestrationGraphRevision(projection, {
      readInputs: createOrchestrationReplyInputs(sources)
    })
    expect(graph.since(undefined).agentOrchestrationByPaneKey?.[pane]?.dispatchId).toBe(failed.id)
    expect(builds).toHaveBeenCalledTimes(1)
    await Promise.resolve()
    notices = 0
    const worktreeId = 'repo::/published'
    const stopProvisioning = new Error('Fixture stops provisioning after publication')
    vi.spyOn(runtime, 'showRepo').mockResolvedValue(repo)
    vi.spyOn(runtime, 'createManagedWorktree').mockImplementationOnce(async (args) => {
      await Promise.resolve()
      expect(notices).toBe(1)
      const warm = graph.since(undefined)
      expect(warm.agentOrchestrationByPaneKey?.[pane]?.dispatchId).toBe(failed.id)
      expect(builds).toHaveBeenCalledTimes(2)
      args.onWorkspaceCreated?.(worktreeId)
      expect(readLiveWorkerWorktrees(db)).toContainEqual({ worktreeId, hostId: null })
      await Promise.resolve()
      expect(notices).toBe(1)
      expect(graph.since(warm.agentOrchestrationRevision)).toEqual({
        agentOrchestrationRevision: warm.agentOrchestrationRevision
      })
      expect(builds).toHaveBeenCalledTimes(2)
      throw stopProvisioning
    })
    await expect(
      createWorkerWorktree({
        runtime,
        db,
        dispatchId: dispatch.id,
        requestedWorktree: 'new-top-level',
        target: { repoSelector: repo.id },
        params: { from: 'term_coordinator', name: 'published', setup: 'skip' },
        agent: 'codex',
        withAgentTerminal: false,
        effects: []
      })
    ).rejects.toBe(stopProvisioning)
  } finally {
    unsubscribe()
    runtime.stopOrchestrationFederationRelay()
    db.close()
  }
})
