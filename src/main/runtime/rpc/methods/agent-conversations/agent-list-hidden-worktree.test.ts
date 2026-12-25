import { describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { RpcDispatcher } from '../../dispatcher'
import { AGENT_CONVERSATION_METHODS } from './agent-conversation-methods'
import type { AgentListResult } from '../../../../../shared/agent-conversations/agent-conversation-contracts'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

function fake<T>(value: unknown): T {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a test fake carries only the fields the code under test reads.
  return value as T
}

const REPO = {
  id: 'repo-1',
  path: '/home/user/proj',
  displayName: 'proj',
  badgeColor: '',
  kind: 'git',
  addedAt: Date.UTC(2026, 6, 1),
  externalWorktreeVisibilityLegacy: false
}
const MAIN = `${REPO.id}::${REPO.path}`
const NESTED = `${REPO.id}::${REPO.path}/.work/wt/1.2`

const worktree = (id: string, isMainWorktree: boolean, hostId: string | null = 'local') => ({
  id,
  repoId: id.split('::')[0],
  path: id.split('::')[1],
  hostId,
  displayName: id.split('/').at(-1),
  branch: 'refs/heads/b',
  head: 'abc',
  isBare: false,
  isArchived: false,
  isMainWorktree,
  lineage: null,
  parentWorktreeId: null,
  childWorktreeIds: []
})

function agentRow(worktreeId: string, index: number): AgentStatusIpcPayload {
  const session = `00000000-0000-4000-8000-${String(index + 1).padStart(12, '0')}`
  return fake({
    paneKey: `agent-session:${session}:main`,
    tabId: `agent-session:${session}`,
    worktreeId,
    connectionId: null,
    structuredHost: { kind: 'local' },
    state: 'working',
    agentType: 'pi',
    prompt: 'Reply OK',
    receivedAt: 1,
    stateStartedAt: 1
  })
}

async function listAgents(
  params: { worktreeId?: string },
  catalog: { repos: object[]; worktrees: object[]; agentWorktreeIds: string[] } = {
    repos: [REPO],
    worktrees: [worktree(MAIN, true), worktree(NESTED, false)],
    agentWorktreeIds: [NESTED]
  }
) {
  const repos = catalog.repos.map((repo) => fake<typeof REPO>(repo))
  const store = {
    getRepos: () => repos,
    getRepo: (id: string) => repos.find((repo) => repo.id === id),
    getSettings: () => ({
      workspaceDir: '/home/user/orca/workspaces',
      nestWorkspaces: true,
      worktreeVisibilityDefaults: { external: 'hide' }
    }),
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    getProjectGroups: () => [],
    getFolderWorkspaces: () => []
  }
  const runtime = new OrcaRuntimeService(fake(store), undefined, {
    getAgentStatusSnapshot: () => catalog.agentWorktreeIds.map(agentRow)
  })
  vi.spyOn(
    fake<{ listResolvedWorktreeSnapshot: () => Promise<unknown> }>(runtime),
    'listResolvedWorktreeSnapshot'
  ).mockResolvedValue({
    worktrees: catalog.worktrees,
    platformByRepoId: new Map(repos.map((repo) => [repo.id, 'linux']))
  })
  const dispatcher = new RpcDispatcher({ runtime, methods: AGENT_CONVERSATION_METHODS })
  const response = await dispatcher.dispatch({
    id: '1',
    authToken: 'x',
    method: 'agent.list',
    params
  })
  if (!response.ok) {
    throw new Error(JSON.stringify(response))
  }
  return fake<AgentListResult>(response.result)
}

// A `git worktree add` worktree in a repo added after the external-visibility rollout is hidden from
// the sidebar by default; its agents still run and must still be listed (#58171).
describe('agent.list in a worktree the sidebar hides', () => {
  it('lists the agent when scoped to that worktree', async () => {
    const result = await listAgents({ worktreeId: NESTED })
    expect(result.agents.map((agent) => agent.worktreeId)).toEqual([NESTED])
    expect(result.hostScope).toEqual({ hostIds: ['local'], omittedHostIds: [] })
  })

  it('still drops worktrees whose owner is ambiguous', async () => {
    // Rows on two hosts with no worktree host leave the owner ambiguous.
    const splitRepo = { ...REPO, id: 'repo-split', path: '/home/user/split' }
    const ambiguousWorktree = `${splitRepo.id}::${splitRepo.path}`
    const result = await listAgents(
      {},
      {
        repos: [REPO, splitRepo, { ...splitRepo, connectionId: 'box' }],
        worktrees: [
          worktree(MAIN, true),
          worktree(NESTED, false),
          worktree(ambiguousWorktree, true, null)
        ],
        agentWorktreeIds: [NESTED, ambiguousWorktree]
      }
    )
    expect(result.agents.map((agent) => agent.worktreeId)).toEqual([NESTED])
  })
})
