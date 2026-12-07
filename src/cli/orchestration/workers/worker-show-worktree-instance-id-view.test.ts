import { afterEach, describe, expect, it, vi } from 'vitest'
import { formatAgentFieldsText } from '../agent-view'
import { WORKER_SHOW_VIEW } from './worker-agent-views'
import { ORCHESTRATION_WORKER_OBSERVATION_HANDLERS } from './worker-observation-handlers'
import type { WorkerShowResult } from './worker-view-results'
import { WORKTREE_HANDLERS } from '../../workspaces/worktree'
import type { RuntimeClient } from '../../runtime/client'

const INSTANCE_ID = '550e8400-e29b-41d4-a716-446655440000'
const WORKTREE_ID = 'repo-1::/workspaces/orca/child-wt'

function workerShowFixture(worktreeInstanceId: string | null | undefined): WorkerShowResult {
  return {
    dispatch: { id: 'ctx_1', taskId: 'task_1', runId: 'run_1', status: 'dispatched' },
    worker: {
      dispatchId: 'ctx_1',
      state: 'ready',
      stage: 'input_accepted',
      agentTerminalHandle: 'term_1',
      worktreeId: WORKTREE_ID,
      ...(worktreeInstanceId !== undefined ? { worktreeInstanceId } : {})
    },
    observation: { agentWait: null }
  }
}

describe('CLI worker-show and worktree show/current instance ID output (#59603)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  it('exposes worktreeInstanceId in default compact JSON/text and omits it when absent or null', () => {
    const withId = WORKER_SHOW_VIEW.fields(workerShowFixture(INSTANCE_ID))
    expect(withId.workspace).toBe(WORKTREE_ID)
    expect(withId.worktreeInstanceId).toBe(INSTANCE_ID)
    expect(formatAgentFieldsText(withId)).toContain(`worktreeInstanceId=${INSTANCE_ID}`)

    const withNull = WORKER_SHOW_VIEW.fields(workerShowFixture(null))
    expect(withNull.worktreeInstanceId).toBeUndefined()
    expect(formatAgentFieldsText(withNull)).not.toContain('worktreeInstanceId=')

    const fromOlderServer = WORKER_SHOW_VIEW.fields(workerShowFixture(undefined))
    expect(fromOlderServer.worktreeInstanceId).toBeUndefined()
  })

  it('prints Worktree instance in worker-show --full text and preserves worktreeInstanceId in --full --json', async () => {
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      logs.push(String(line))
    })
    const client = {
      call: vi.fn(async () => ({ ok: true as const, result: workerShowFixture(INSTANCE_ID) }))
    } as unknown as RuntimeClient

    const handler = ORCHESTRATION_WORKER_OBSERVATION_HANDLERS['orchestration worker-show']
    await handler({
      flags: new Map<string, string | boolean>([
        ['dispatch', 'ctx_1'],
        ['full', true]
      ]),
      client,
      cwd: '/tmp',
      json: false,
      rawArgs: []
    })
    expect(logs[0]).toContain(`Worktree instance: ${INSTANCE_ID}`)

    logs.length = 0
    await handler({
      flags: new Map<string, string | boolean>([
        ['dispatch', 'ctx_1'],
        ['full', true]
      ]),
      client,
      cwd: '/tmp',
      json: true,
      rawArgs: []
    })
    const parsed = JSON.parse(logs[0]) as { result: WorkerShowResult }
    expect(parsed.result.worker.worktreeInstanceId).toBe(INSTANCE_ID)
  })

  it('preserves instanceId in worktree show and worktree current JSON and text output', async () => {
    const logs: string[] = []
    vi.spyOn(console, 'log').mockImplementation((line: unknown) => {
      logs.push(String(line))
    })
    const record = {
      id: WORKTREE_ID,
      instanceId: INSTANCE_ID,
      repoId: 'repo-1',
      hostId: 'local',
      path: '/workspaces/orca/child-wt',
      head: 'abc123',
      branch: 'feat/child',
      isBare: false,
      isMainWorktree: false,
      displayName: 'child-wt',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      parentWorktreeId: null,
      childWorktreeIds: [],
      lineage: null,
      git: {
        path: '/workspaces/orca/child-wt',
        head: 'abc123',
        branch: 'feat/child',
        isBare: false,
        isMainWorktree: false
      }
    }
    const client = {
      isRemote: false,
      call: vi.fn(async (method: string) => {
        if (method === 'worktree.show') {
          return { ok: true as const, result: { worktree: record } }
        }
        if (method === 'worktree.list') {
          return {
            ok: true as const,
            result: { worktrees: [record], totalCount: 1, truncated: false }
          }
        }
        if (method === 'folderWorkspace.list') {
          return { ok: true as const, result: { folderWorkspaces: [] } }
        }
        throw new Error(`Unexpected RPC method: ${method}`)
      })
    } as unknown as RuntimeClient

    await WORKTREE_HANDLERS['worktree show']({
      flags: new Map<string, string | boolean>([['worktree', `id:${WORKTREE_ID}`]]),
      client,
      cwd: '/workspaces/orca/child-wt',
      json: true,
      rawArgs: []
    })
    const shownJson = JSON.parse(logs[0]) as { result: { worktree: { instanceId?: string } } }
    expect(shownJson.result.worktree.instanceId).toBe(INSTANCE_ID)

    logs.length = 0
    await WORKTREE_HANDLERS['worktree current']({
      flags: new Map(),
      client,
      cwd: '/workspaces/orca/child-wt',
      json: false,
      rawArgs: []
    })
    expect(logs[0]).toContain(`instanceId: ${INSTANCE_ID}`)
  })
})
