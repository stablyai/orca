import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { registerBoundPty } from '../../../terminal/layout/bind-first-pane.test-fixture'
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

const FIXED_NOW = 1_796_000_000_000
const REPO = {
  id: 'repo-1',
  path: '/home/user/proj',
  displayName: 'proj',
  badgeColor: '',
  kind: 'git',
  addedAt: Date.UTC(2026, 6, 1),
  externalWorktreeVisibilityLegacy: false
}
const WORKTREE = `${REPO.id}::${REPO.path}`
const TAB = '33333333-3333-4333-8333-333333333333'
const LEAF = '44444444-4444-4444-8444-444444444444'
const PANE_KEY = `${TAB}:${LEAF}`
const HANDLE = 'term_55555555-5555-4555-8555-555555555555'
const RULE = '─'.repeat(60)
const QUESTION_DIALOG = `${RULE}\r\n Which plan?\r\n\r\n❯ 1. Ship it\r\n  2. Wait\r\n\r\nEnter to select · ↑/↓ to navigate · Esc to cancel\r\n`
const IDLE_PROMPT = `${RULE}\r\n❯ \r\n${RULE}\r\n  ? for shortcuts\r\n`

type Internals = {
  ptysById: Map<string, { spawnPaneKey?: string }>
  headlessTerminals: Map<string, { writeChain: Promise<void> }>
}

/** A Claude session left on a question when Orca restarted: its process and PTY survived. */
async function listAfterRestart(state: 'waiting' | 'working', screen: string) {
  const store = partialRuntimeStore({
    getProjectGroups: () => [],
    getRepos: () => [fake(REPO)],
    getRepo: () => fake(REPO),
    getSettings: () => fake({ workspaceDir: '/home/user/orca/workspaces', nestWorkspaces: true }),
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    getFolderWorkspaces: () => []
  })
  // Hydration marks every saved row that is not done as restoredUnconfirmed.
  const restoredRow = fake<AgentStatusIpcPayload>({
    paneKey: PANE_KEY,
    tabId: TAB,
    worktreeId: WORKTREE,
    connectionId: null,
    state,
    agentType: 'claude',
    prompt: 'Pick a plan',
    hookEventName: 'PermissionRequest',
    restoredUnconfirmed: true,
    receivedAt: FIXED_NOW - 2 * 60 * 60_000,
    stateStartedAt: FIXED_NOW - 2 * 60 * 60_000
  })
  const runtime = new OrcaRuntimeService(store, undefined, {
    getAgentStatusSnapshot: () => [restoredRow]
  })
  runtime.setPtyController({
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => 'claude',
    getSize: () => ({ cols: 120, rows: 40 })
  })
  vi.spyOn(
    fake<{ listResolvedWorktreeSnapshot: () => Promise<unknown> }>(runtime),
    'listResolvedWorktreeSnapshot'
  ).mockResolvedValue({
    worktrees: [
      {
        id: WORKTREE,
        repoId: REPO.id,
        path: REPO.path,
        hostId: 'local',
        displayName: 'proj',
        branch: 'refs/heads/main',
        head: 'abc',
        isBare: false,
        isArchived: false,
        isMainWorktree: true,
        lineage: null,
        parentWorktreeId: null,
        childWorktreeIds: []
      }
    ],
    platformByRepoId: new Map([[REPO.id, 'linux']])
  })
  registerBoundPty(runtime, 'pty-1', WORKTREE, null, {
    tabId: TAB,
    leafId: LEAF,
    terminalHandle: HANDLE
  })
  const internals = fake<Internals>(runtime)
  internals.ptysById.get('pty-1')!.spawnPaneKey = PANE_KEY
  runtime.onPtyData('pty-1', `\x1b[2J\x1b[H${screen}`, FIXED_NOW)
  await internals.headlessTerminals.get('pty-1')?.writeChain
  try {
    const response = await new RpcDispatcher({
      runtime,
      methods: AGENT_CONVERSATION_METHODS
    }).dispatch({ id: '1', authToken: 'x', method: 'agent.list', params: {} })
    if (!response.ok) {
      throw new Error(JSON.stringify(response))
    }
    return fake<AgentListResult>(response.result).agents.filter(
      (agent) => agent.paneKey === PANE_KEY
    )
  } finally {
    await runtime.onPtyExit('pty-1', 0)
  }
}

// No input reaches a pane while Orca is down, so a question open at shutdown still needs the user.
describe('agent.list after a restart that a Claude session on a question survived', () => {
  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'] })
    vi.setSystemTime(FIXED_NOW)
  })

  afterEach(() => {
    vi.useRealTimers()
  })

  it('lists the session waiting only while its screen may still show the dialog', async () => {
    const states = async (state: 'waiting' | 'working', screen: string) =>
      (await listAfterRestart(state, screen)).map((agent) => agent.state)
    expect(await states('waiting', QUESTION_DIALOG)).toEqual(['waiting'])
    expect(await states('waiting', IDLE_PROMPT)).toEqual([])
    // Restored work makes no claim: it may have finished while Orca was down.
    expect(await states('working', QUESTION_DIALOG)).toEqual([])
  })
})
