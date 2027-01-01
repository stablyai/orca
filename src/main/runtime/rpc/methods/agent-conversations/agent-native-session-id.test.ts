import { afterEach, describe, expect, it, vi } from 'vitest'
import { OrcaRuntimeService } from '../../../orca-runtime'
import { partialRuntimeStore } from '../../../construction/test-context/runtime-store-partial-fixture'
import { RpcDispatcher } from '../../dispatcher'
import { AGENT_CONVERSATION_METHODS } from './agent-conversation-methods'
import type {
  AgentListResult,
  AgentShowResult
} from '#shared/agent-conversations/agent-conversation-contracts'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import { agentHookServer } from '../../../../agent-hooks/server/agent-hook-server'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import type { PaneAgentIdentities } from '../../../../agent-hooks/identity/pane-agent-identities'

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

/** One of the hook server's private collaborators, for spying on what it reads. */
function hookServerPart(name: string): unknown {
  return Reflect.get(Reflect.get(agentHookServer, 'parts'), name)
}

const NOW = Date.UTC(2026, 6, 2)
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
const PANE_KEY = `${TAB}:44444444-4444-4444-8444-444444444444`
const CLAUDE_SESSION = '66666666-6666-4666-8666-666666666666'
const TERMINAL_AGENT = testOrcaSessionId('0a1b2c3d-4e5f-4a6b-8c7d-9e0f1a2b3c4d')

/** Orca restarted with a pane it slept: only the saved sleep record names its agent. */
function runtimeWithSleptPane(saved: Partial<SleepingAgentSessionRecord> = {}) {
  const record: SleepingAgentSessionRecord = {
    paneKey: PANE_KEY,
    tabId: TAB,
    worktreeId: WORKTREE,
    agent: 'claude',
    providerSession: { key: 'session_id', id: CLAUDE_SESSION },
    prompt: 'Ship it',
    state: 'done',
    capturedAt: NOW,
    updatedAt: NOW,
    origin: 'worktree-sleep',
    ...saved
  }
  const store = partialRuntimeStore({
    getRepos: () => [fake(REPO)],
    getRepo: () => fake(REPO),
    getSettings: () => fake({ workspaceDir: '/home/user/orca/workspaces', nestWorkspaces: true }),
    getAllWorktreeMeta: () => ({}),
    getWorktreeMeta: () => undefined,
    getFolderWorkspaces: () => [],
    getProjectGroups: () => [],
    getWorkspaceSession: () =>
      fake({
        tabsByWorktree: { [WORKTREE]: [{ id: TAB, worktreeId: WORKTREE }] },
        sleepingAgentSessionsByPaneKey: { [PANE_KEY]: record }
      })
  })
  const runtime = new OrcaRuntimeService(store, undefined, {
    getAgentStatusSnapshot: () => []
  })
  vi.spyOn(runtime.parts.catalog, 'listResolvedWorktreeSnapshot').mockResolvedValue(
    fake({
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
  )
  return runtime
}

async function dispatch<T>(runtime: OrcaRuntimeService, method: string, params: unknown) {
  const response = await new RpcDispatcher({
    runtime,
    methods: AGENT_CONVERSATION_METHODS
  }).dispatch({ id: '1', authToken: 'x', method, params })
  if (!response.ok) {
    throw new Error(JSON.stringify(response))
  }
  return fake<T>(response.result)
}

afterEach(() => vi.restoreAllMocks())

describe('agent.list native session ids', () => {
  it("names a slept terminal agent's provider session from its saved record after a restart", async () => {
    const { agents } = await dispatch<AgentListResult>(runtimeWithSleptPane(), 'agent.list', {})
    expect(
      agents.map(({ paneKey, kind, state, nativeSessionId }) => [
        paneKey,
        kind,
        state,
        nativeSessionId
      ])
    ).toEqual([[PANE_KEY, 'terminal', 'done', CLAUDE_SESSION]])
  })
})

describe('agent.show native session ids', () => {
  it("names a terminal agent's provider session from its own row, not an earlier agent's in the pane", async () => {
    vi.spyOn(agentHookServer, 'isTerminalAgentId').mockResolvedValue(true)
    vi.spyOn(agentHookServer, 'terminalAgentPlaces').mockResolvedValue([
      { paneKey: PANE_KEY, worktreeId: WORKTREE }
    ])
    const row = (orcaSessionId: string, id: string) =>
      fake<AgentStatusIpcPayload>({
        paneKey: PANE_KEY,
        tabId: TAB,
        worktreeId: WORKTREE,
        connectionId: null,
        orcaSessionId,
        providerSession: { id },
        agentType: 'claude',
        state: 'done',
        prompt: '',
        receivedAt: NOW,
        stateStartedAt: NOW
      })
    vi.spyOn(agentHookServer, 'getPublicStatusSnapshotForPane').mockReturnValue([
      row(testOrcaSessionId('9f8e7d6c-5b4a-4321-8fed-cba987654321'), 'earlier-session'),
      row(TERMINAL_AGENT, CLAUDE_SESSION)
    ])

    const shown = await dispatch<AgentShowResult>(runtimeWithSleptPane(), 'agent.show', {
      id: `orca_session_id:${TERMINAL_AGENT}`
    })

    expect(shown).toMatchObject({ kind: 'terminal', nativeSessionId: CLAUDE_SESSION })
    expect(shown.places.map((place) => place.nativeSessionId)).toEqual([CLAUDE_SESSION])
  })

  /** After a restart the slept pane has no hook row; the agent's persisted provider key names it. */
  function sleptAgentLinkedTo(providerSessionId: string, wslDistro = '') {
    vi.spyOn(agentHookServer, 'isTerminalAgentId').mockResolvedValue(true)
    vi.spyOn(agentHookServer, 'terminalAgentPlaces').mockResolvedValue([])
    vi.spyOn(agentHookServer, 'getPublicStatusSnapshotForPane').mockReturnValue([])
    const identities = fake<PaneAgentIdentities>(hookServerPart('agentIdentities'))
    vi.spyOn(identities, 'placesOf').mockReturnValue([])
    vi.spyOn(identities, 'providerKeyOf').mockResolvedValue({
      key: {
        executionHost: 'local',
        wslDistro,
        agent: 'claude',
        providerSessionId,
        locator: ''
      }
    })
  }

  it("names a slept terminal agent's provider session from its saved record after a restart, as agent.list does", async () => {
    sleptAgentLinkedTo(CLAUDE_SESSION)

    const shown = await dispatch<AgentShowResult>(runtimeWithSleptPane(), 'agent.show', {
      id: `orca_session_id:${TERMINAL_AGENT}`
    })

    expect(shown).toMatchObject({ kind: 'terminal', nativeSessionId: CLAUDE_SESSION })
  })

  it.each(['quit', 'live'] as const)(
    'never takes the id of a %s checkpoint, which agent.list does not count as a slept pane',
    async (origin) => {
      sleptAgentLinkedTo(CLAUDE_SESSION)

      const shown = await dispatch<AgentShowResult>(
        runtimeWithSleptPane({ origin }),
        'agent.show',
        {
          id: `orca_session_id:${TERMINAL_AGENT}`
        }
      )

      expect(shown).toMatchObject({ kind: 'terminal', nativeSessionId: null })
    }
  )

  it("never takes the id of an exited agent's resume-only row, which has no place", async () => {
    sleptAgentLinkedTo(CLAUDE_SESSION)
    vi.spyOn(
      fake<{ liveTranscriptSource: () => unknown }>(hookServerPart('agentDirectory')),
      'liveTranscriptSource'
    ).mockReturnValue({ providerSession: { key: 'session_id', id: CLAUDE_SESSION } })

    const shown = await dispatch<AgentShowResult>(
      runtimeWithSleptPane({ origin: 'quit' }),
      'agent.show',
      {
        id: `orca_session_id:${TERMINAL_AGENT}`
      }
    )

    expect(shown).toMatchObject({ kind: 'terminal', places: [], nativeSessionId: null })
  })

  it("never takes the id of a saved record its persisted provider key doesn't name", async () => {
    sleptAgentLinkedTo('77777777-7777-4777-8777-777777777777')

    const shown = await dispatch<AgentShowResult>(runtimeWithSleptPane(), 'agent.show', {
      id: `orca_session_id:${TERMINAL_AGENT}`
    })

    expect(shown).toMatchObject({ kind: 'terminal', nativeSessionId: null })
  })

  describe('on Windows', () => {
    const platform = Object.getOwnPropertyDescriptor(process, 'platform')
    afterEach(() => platform && Object.defineProperty(process, 'platform', platform))
    /** A WSL agent slept in its distro: the record's connection id names the distro. */
    const sleptInUbuntu = () =>
      runtimeWithSleptPane({
        connectionId: 'wsl:Ubuntu',
        providerSession: {
          key: 'session_id',
          id: CLAUDE_SESSION,
          transcriptPath: '/home/user/.claude/projects/proj/session.jsonl'
        }
      })

    it("names a slept WSL agent's provider session from the saved record of its complete key", async () => {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      sleptAgentLinkedTo(CLAUDE_SESSION, 'Ubuntu')

      const shown = await dispatch<AgentShowResult>(sleptInUbuntu(), 'agent.show', {
        id: `orca_session_id:${TERMINAL_AGENT}`
      })

      expect(shown).toMatchObject({ kind: 'terminal', nativeSessionId: CLAUDE_SESSION })
    })

    it('never takes the id of a saved record from another distro', async () => {
      Object.defineProperty(process, 'platform', { configurable: true, value: 'win32' })
      sleptAgentLinkedTo(CLAUDE_SESSION, 'Debian')

      const shown = await dispatch<AgentShowResult>(sleptInUbuntu(), 'agent.show', {
        id: `orca_session_id:${TERMINAL_AGENT}`
      })

      expect(shown).toMatchObject({ kind: 'terminal', nativeSessionId: null })
    })
  })

  it('is null for a terminal agent with no open or sleeping pane', async () => {
    vi.spyOn(agentHookServer, 'isTerminalAgentId').mockResolvedValue(true)
    vi.spyOn(agentHookServer, 'terminalAgentPlaces').mockResolvedValue([])

    const shown = await dispatch<AgentShowResult>(runtimeWithSleptPane(), 'agent.show', {
      id: `orca_session_id:${TERMINAL_AGENT}`
    })

    expect(shown).toMatchObject({ kind: 'terminal', nativeSessionId: null, places: [] })
  })
})
