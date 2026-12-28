import { describe, expect, it, vi } from 'vitest'
import {
  resolveOrchestrationWorktreeId,
  assertWorkspaceWorkerPage,
  assertWorkerShowTarget,
  nextWorkspaceWorkerCursor,
  assertWorktreeFilteredWorkerList,
  resolveWorkerShowDispatchFromList,
  workerListWorkspaceId
} from './worker-worktree-selection'
import { RuntimeClient } from '../../runtime/client'
import { RuntimeClientError } from '../../runtime/connection/types'
import type { WorkerListResult } from '#shared/orchestration/workers/orchestration-worker-view-results'

vi.mock('../../runtime/pairing/environments', () => ({
  resolveEnvironment: async () => ({ id: 'server' })
}))

vi.mock('../../runtime/client', () => ({
  RuntimeClient: class {
    constructor(
      readonly userDataPath: string,
      _timeout?: number,
      _pairingCode?: string,
      readonly environment?: string
    ) {}

    async call(_method: string, { worktree }: { worktree: string }) {
      const id = this.environment ? 'folder:remote' : 'folder:local'
      if (worktree !== 'name:dev' && worktree !== id) {
        throw new Error('Unknown workspace on this server')
      }
      return { result: { worktree: { id } } }
    }
  }
}))

describe('worker worktree selection', () => {
  it('keeps same-named folder workspaces scoped to the selected server', async () => {
    const client = new RuntimeClient('/profile')
    const flags = new Map([['worktree', 'name:dev']])
    expect(await resolveOrchestrationWorktreeId(flags, '/', client)).toBe('folder:local')
    expect(await resolveOrchestrationWorktreeId(flags, '/', client, 'server')).toBe('folder:remote')
  })

  it('requires exactly one worker-show target', () => {
    expect(() =>
      assertWorkerShowTarget(
        new Map([
          ['dispatch', 'd1'],
          ['worktree', 'active']
        ])
      )
    ).toThrow(RuntimeClientError)
    expect(() => assertWorkerShowTarget(new Map())).toThrow(RuntimeClientError)
    expect(assertWorkerShowTarget(new Map([['dispatch', 'd1']]))).toEqual({
      dispatch: 'd1',
      worktree: false
    })
    expect(assertWorkerShowTarget(new Map([['worktree', 'path:/x']]))).toEqual({
      dispatch: undefined,
      worktree: true
    })
  })

  it('picks the sole worker or the only live worker in a workspace', () => {
    const workers = [
      {
        dispatchId: 'd_old',
        taskId: 't',
        runId: 'r',
        workerState: 'succeeded',
        dispatchStatus: 'completed',
        agentTerminalHandle: null,
        terminalState: 'released',
        resource: { worktreeId: 'wt-1' }
      },
      {
        dispatchId: 'd_live',
        taskId: 't',
        runId: 'r',
        workerState: 'ready',
        dispatchStatus: 'running',
        agentTerminalHandle: 'term',
        terminalState: 'active',
        resource: { worktreeId: 'wt-1' }
      }
    ] satisfies WorkerListResult['workers']

    expect(resolveWorkerShowDispatchFromList(workers, 'wt-1')).toBe('d_live')
    expect(resolveWorkerShowDispatchFromList([workers[0]!], 'wt-1')).toBe('d_old')
    expect(() => resolveWorkerShowDispatchFromList([], 'wt-1')).toThrow(RuntimeClientError)
    expect(() =>
      resolveWorkerShowDispatchFromList(
        [workers[1]!, { ...workers[1]!, dispatchId: 'd_other' }],
        'wt-1'
      )
    ).toThrow(RuntimeClientError)
  })

  it('refuses worker-list rows that escaped a worktree filter', () => {
    const row = {
      dispatchId: 'd',
      taskId: 't',
      runId: 'r',
      workerState: 'ready',
      dispatchStatus: 'running',
      agentTerminalHandle: null,
      terminalState: 'active',
      resource: { worktreeId: 'wt-other' }
    } satisfies WorkerListResult['workers'][number]
    expect(() => assertWorktreeFilteredWorkerList([row], 'wt-1')).toThrow(RuntimeClientError)
    assertWorktreeFilteredWorkerList([{ ...row, resource: { worktreeId: 'wt-1' } }], 'wt-1')
    const paired = { ...row, resource: null, worktreeId: 'wt-1' }
    assertWorktreeFilteredWorkerList([paired], 'wt-1')
    expect(resolveWorkerShowDispatchFromList([paired], 'wt-1')).toBe('d')
    expect(() => assertWorktreeFilteredWorkerList([paired], 'wt-other')).toThrow(RuntimeClientError)
  })

  it('rejects missing workers without mistaking a cursor continuation for a complete list', () => {
    const workers: WorkerListResult['workers'] = [
      {
        dispatchId: 'd1',
        taskId: 't',
        runId: 'r',
        workerState: 'ready',
        dispatchStatus: 'running',
        agentTerminalHandle: null,
        terminalState: null,
        worktreeId: 'wt-1'
      }
    ]
    const page = { total: 2, hasMore: false, nextCursor: null }
    expect(() => assertWorkspaceWorkerPage({ workers, page }, 'wt-1')).toThrow(/incomplete/)
    assertWorkspaceWorkerPage(
      { workers, page: { ...page, hasMore: true, nextCursor: 'p2' } },
      'wt-1'
    )
    assertWorkspaceWorkerPage({ workers, page }, 'wt-1', 'p2')
  })

  it('requires the complete paired and local inventory before choosing a dispatch', () => {
    const last = { total: 103, hasMore: false, nextCursor: null }
    expect(nextWorkspaceWorkerCursor({ ...last, hasMore: true, nextCursor: 'p2' }, 101)).toBe('p2')
    expect(() => nextWorkspaceWorkerCursor(last, 102)).toThrow(/incomplete/)
    expect(nextWorkspaceWorkerCursor(last, 103)).toBeUndefined()
    expect(() => nextWorkspaceWorkerCursor({ ...last, hasMore: true }, 101)).toThrow(/incomplete/)
  })

  it('reads workspace ids from list rows', () => {
    const worker = {
      dispatchId: 'd',
      taskId: 't',
      runId: 'r',
      workerState: 'ready',
      dispatchStatus: 'running',
      agentTerminalHandle: null,
      terminalState: 'active',
      resource: { worktreeId: 'wt-res' }
    } satisfies WorkerListResult['workers'][number]
    expect(workerListWorkspaceId(worker)).toBe('wt-res')
  })
})
