import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { closeTestStores, createStore, testState } from '../../persistence/persistence-test-harness'
import { foundAgentSessionRecord } from '../agent-session/records/agent-session-record-founding'
import { resolveAgentLaunchProvenance } from '../rpc/methods/agent-launch/agent-launch-provenance'
import {
  clearStructuredHostStub,
  hostStub
} from '../rpc/methods/structured-sessions/protocol/structured-agent-session-rpc.test-fixture'
import { committedMobileSessionTabClose } from '../session-lifecycle/close/mobile-session-tab-close-outcome'
import type { ResolvedWorktree } from '../workspaces/catalog/runtime-worktree-path-identity'
import { ThreadsPart } from './threads-part'
import type { ThreadsDeps } from './threads-contract'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const WORKTREE = 'repo::/work/main'
const EPHEMERAL_ID = 'aaaa1111-1111-4111-8111-111111111111'
const NORMAL_ID = 'bbbb2222-2222-4222-8222-222222222222'
const PARENT_ID = 'cccc3333-3333-4333-8333-333333333333'

let records: Map<string, AgentSessionRecord>
let visibleTabs: Set<string>
let statusRows: Map<string, AgentStatusIpcPayload>
let notifyThreadsChanged: ReturnType<typeof vi.fn<() => void>>
let threads: ThreadsPart

function makeRecord(
  sessionId: string,
  overrides: Partial<AgentSessionRecord> = {}
): AgentSessionRecord {
  const base = agentSessionRecordFixture()
  return {
    ...base,
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: WORKTREE,
      workspaceKind: 'git-worktree'
    },
    provider: 'claude',
    conversationName: `Chat ${sessionId.slice(0, 6)}`,
    lastTurn: { state: 'settled', outcome: 'success', at: 5000, prompt: 'Do work' },
    createdAt: 4000,
    updatedAt: 5000,
    lease: { ...base.lease, sessionId, claimStatus: 'released' },
    ...overrides
  }
}

function setupThreads(): void {
  const runtimeStore = createStore()
  records = new Map()
  visibleTabs = new Set()
  statusRows = new Map()
  notifyThreadsChanged = vi.fn<() => void>()

  const host = hostStub()
  Reflect.set(host, 'readStatusSummary', () => null)
  Reflect.set(host.deps, 'store', {
    hostId: 'local',
    deletedChats: { hasSession: () => false },
    getRecord: (id: string) => records.get(id) ?? null,
    getConversation: (id: string) => {
      const rec = records.get(id)
      return rec ? agentSessionConversationView(rec) : null
    },
    listConversations: () => [...records.values()].map(agentSessionConversationView),
    isSessionTabVisible: (id: string) => visibleTabs.has(id),
    listVisibleSessionIds: () => [...visibleTabs],
    listClearedFrom: () => [],
    latestClearedFrom: () => null
  })
  setStructuredAgentSessionHost(host)

  const worktrees: ResolvedWorktree[] = [
    {
      id: WORKTREE,
      repoId: 'repo',
      path: '/work/main',
      head: 'abc123',
      branch: 'main',
      isBare: false,
      isMainWorktree: true,
      displayName: 'main',
      comment: '',
      linkedIssue: null,
      linkedPR: null,
      linkedLinearIssue: null,
      linkedLinearIssueWorkspaceId: null,
      linkedLinearIssueOrganizationUrlKey: null,
      isArchived: false,
      isUnread: false,
      isPinned: false,
      sortOrder: 0,
      lastActivityAt: 0,
      parentWorktreeId: null,
      childWorktreeIds: [],
      lineage: null,
      git: {
        path: '/work/main',
        head: 'abc123',
        branch: 'main',
        isBare: false,
        isMainWorktree: true
      }
    }
  ]
  const snapshot = { worktrees, platformByRepoId: new Map<string, NodeJS.Platform>() }

  const deps: ThreadsDeps = {
    host: {
      store: runtimeStore,
      requireStore: () => runtimeStore,
      inputs: { retireUserClosedPaneResume: () => {} }
    },
    records: {
      hasLiveTerminalForPaneKey: () => false,
      getTerminalHandleForPaneKey: () => null,
      getPtyRecordForPaneKey: () => null
    },
    catalog: {
      listResolvedWorktreeSnapshot: async () => snapshot,
      visibleResolvedWorktreeSnapshot: () => snapshot
    },
    events: {
      emitClientEvent: vi.fn(),
      notifyThreadsChanged,
      agentList: { noteFallback: vi.fn() }
    },
    agents: {
      agentTransitions: { subscribeHostLists: () => () => {} },
      paneAgentStatuses: {
        list: () => [...statusRows.values()]
      },
      readAgentStatusOfPanes: (panes) =>
        panes.flatMap((pane) => {
          const row = statusRows.get(pane)
          return row ? [row] : []
        }),
      readPaneAgentIdentity: () => null,
      getAgentStatusOrchestrationContextForPaneKey: () => undefined
    },
    bots: {
      agentOrchestrationByPaneKey: () => ({}),
      agentListChangedBotIds: () => undefined,
      botOfWorkspace: () => null
    },
    mail: { orchestrationSenderNames: { agentRowNamer: () => () => null } },
    queries: { inspectTerminalProcess: vi.fn() },
    tabClose: {
      closeTerminal: vi.fn(),
      closeMobileSessionTab: vi.fn(async (_worktree, tabId) =>
        committedMobileSessionTabClose({ forgetTabs: () => {} }, WORKTREE, [tabId])
      )
    },
    ptyHost: { ptyController: null }
  }

  threads = new ThreadsPart(deps)
  threads.start()
}

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-ephemeral-threads-'))
  setupThreads()
})

afterEach(async () => {
  clearStructuredHostStub()
  await closeTestStores()
  rmSync(testState.dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('agent launch provenance resolution and persistence', () => {
  it('captures chat caller identity automatically and leaves plain user shell launches untouched', async () => {
    const runtimeStub = {
      parts: {
        records: {
          getPaneKeyForTerminalHandle: (handle: string) =>
            handle === 'term-agent' ? 'tab-1:leaf-1' : 'tab-2:leaf-1',
          getLivePtyForHandle: (handle: string) =>
            handle === 'term-agent'
              ? { record: { ptyId: 'pty-agent' } }
              : { record: { ptyId: 'pty-shell' } },
          handles: new Map(),
          ptysById: new Map([
            ['pty-agent', { launchAgent: 'claude' }],
            ['pty-shell', {}]
          ])
        },
        agents: {
          checkTerminalAgentPresence: async (handle: string) =>
            handle === 'term-agent' ? 'live' : 'absent',
          getFreshExplicitAgentStatusForPty: () => null,
          readAgentStatusOfPanes: (panes: readonly string[]) =>
            panes[0] === 'tab-1:leaf-1' ? [{ orcaSessionId: PARENT_ID }] : []
        }
      }
    }

    const fromChat = await resolveAgentLaunchProvenance(
      {
        caller: { kind: 'local-cli' },
        orchestrationCompatibilityEvidence: { agentSessionId: PARENT_ID },
        runtime: runtimeStub
      },
      { ephemeral: true }
    )
    expect(fromChat).toEqual({
      launchedByAgent: true,
      parentSessionId: PARENT_ID,
      ephemeral: true
    })

    const fromAgentTerminal = await resolveAgentLaunchProvenance(
      {
        caller: { kind: 'local-cli' },
        orchestrationCompatibilityEvidence: { terminalHandle: 'term-agent' },
        runtime: runtimeStub
      },
      {}
    )
    expect(fromAgentTerminal).toEqual({
      launchedByAgent: true,
      parentSessionId: PARENT_ID
    })

    const fromPlainUserShell = await resolveAgentLaunchProvenance(
      {
        caller: { kind: 'local-cli' },
        orchestrationCompatibilityEvidence: { terminalHandle: 'term-shell' },
        runtime: runtimeStub
      },
      {}
    )
    expect(fromPlainUserShell).toEqual({})

    const founded = foundAgentSessionRecord(
      {
        sessionId: EPHEMERAL_ID,
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: WORKTREE,
          workspaceKind: 'git-worktree'
        },
        provider: 'claude',
        accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/home/.claude' },
        ...fromChat
      },
      { claimKeyId: 'claim-1', now: 1000 }
    )
    expect(founded.launchedByAgent).toBe(true)
    expect(founded.parentSessionId).toBe(PARENT_ID)
    expect(founded.ephemeral).toBe(true)
  })
})

describe('ephemeral chat auto-archive lifecycle', () => {
  it('auto-archives an ephemeral chat once settled and tab-closed, keeps it restorable, and never auto-archives ordinary chats', async () => {
    const now = Date.now()
    records.set(
      EPHEMERAL_ID,
      makeRecord(EPHEMERAL_ID, {
        launchedByAgent: true,
        parentSessionId: PARENT_ID,
        ephemeral: true,
        updatedAt: now - 500,
        lastTurn: { state: 'settled', outcome: 'success', at: now - 500, prompt: 'Subagent task' }
      })
    )
    records.set(
      NORMAL_ID,
      makeRecord(NORMAL_ID, {
        updatedAt: now - 500,
        lastTurn: { state: 'settled', outcome: 'success', at: now - 500, prompt: 'User task' }
      })
    )
    visibleTabs.add(EPHEMERAL_ID)
    visibleTabs.add(NORMAL_ID)

    const ephemeralDoneRow: AgentStatusIpcPayload = {
      paneKey: chatPaneKey(EPHEMERAL_ID),
      worktreeId: WORKTREE,
      connectionId: null,
      state: 'done',
      prompt: 'Subagent task',
      agentType: 'claude',
      receivedAt: now - 500,
      stateStartedAt: now - 500,
      turnStartedAt: now - 800,
      structuredHost: 'owned'
    }
    const normalDoneRow: AgentStatusIpcPayload = {
      ...ephemeralDoneRow,
      paneKey: chatPaneKey(NORMAL_ID),
      prompt: 'User task'
    }
    statusRows.set(ephemeralDoneRow.paneKey, ephemeralDoneRow)
    statusRows.set(normalDoneRow.paneKey, normalDoneRow)

    // While tabs are open, neither chat is auto-archived.
    threads.agentRowChanged(ephemeralDoneRow)
    threads.agentRowChanged(normalDoneRow)
    const openList = await threads.listSidebarChats({ worktreeId: WORKTREE })
    expect(openList.chats.map((c) => c.sessionId)).toEqual(
      expect.arrayContaining([EPHEMERAL_ID, NORMAL_ID])
    )

    // Close both tabs: ephemeral auto-archives, normal user chat stays visible in sidebar.
    visibleTabs.delete(EPHEMERAL_ID)
    visibleTabs.delete(NORMAL_ID)
    notifyThreadsChanged.mockClear()
    threads.chatTabHidden(EPHEMERAL_ID)
    threads.chatTabHidden(NORMAL_ID)

    expect(notifyThreadsChanged).toHaveBeenCalled()
    const afterClose = await threads.listSidebarChats({ worktreeId: WORKTREE })
    expect(afterClose.chats.map((c) => c.sessionId)).toEqual([NORMAL_ID])

    const withArchived = await threads.listSidebarChats({
      worktreeId: WORKTREE,
      includeArchived: true
    })
    expect(withArchived.chats).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          sessionId: EPHEMERAL_ID,
          archived: true,
          openTab: false,
          ephemeral: true,
          launchedByAgent: true,
          parentSessionId: PARENT_ID
        }),
        expect.objectContaining({
          sessionId: NORMAL_ID,
          archived: false,
          openTab: false,
          ephemeral: false
        })
      ])
    )

    // Unarchiving an auto-archived ephemeral chat restores it and prevents immediate re-archiving for the same turn.
    const ephemeralConv = agentSessionConversationView(records.get(EPHEMERAL_ID)!)
    await threads.unarchiveSidebarChat(ephemeralConv)
    threads.chatTabHidden(EPHEMERAL_ID)
    const afterUnarchive = await threads.listSidebarChats({ worktreeId: WORKTREE })
    expect(afterUnarchive.chats.map((c) => c.sessionId)).toEqual(
      expect.arrayContaining([EPHEMERAL_ID, NORMAL_ID])
    )
  })

  it('auto-archives an ephemeral chat that finishes a turn after its tab was already closed, without archiving while running', async () => {
    const now = Date.now()
    records.set(
      EPHEMERAL_ID,
      makeRecord(EPHEMERAL_ID, {
        launchedByAgent: true,
        ephemeral: true,
        updatedAt: now - 200,
        lastTurn: { state: 'open', at: now - 200, prompt: 'Background subtask' }
      })
    )
    // Tab already closed while running.
    const workingRow: AgentStatusIpcPayload = {
      paneKey: chatPaneKey(EPHEMERAL_ID),
      worktreeId: WORKTREE,
      connectionId: null,
      state: 'working',
      prompt: 'Background subtask',
      agentType: 'claude',
      receivedAt: now - 200,
      stateStartedAt: now - 200,
      turnStartedAt: now - 200,
      structuredHost: 'owned'
    }
    statusRows.set(workingRow.paneKey, workingRow)
    threads.agentRowChanged(workingRow)

    const whileRunning = await threads.listSidebarChats({ worktreeId: WORKTREE })
    expect(whileRunning.chats).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ sessionId: EPHEMERAL_ID, archived: false })
      ])
    )

    // Now the turn settles to done while tab remains closed.
    const doneRow: AgentStatusIpcPayload = {
      ...workingRow,
      state: 'done',
      receivedAt: now,
      stateStartedAt: now
    }
    statusRows.set(doneRow.paneKey, doneRow)
    records.set(
      EPHEMERAL_ID,
      makeRecord(EPHEMERAL_ID, {
        launchedByAgent: true,
        ephemeral: true,
        updatedAt: now,
        lastTurn: { state: 'settled', outcome: 'success', at: now, prompt: 'Background subtask' }
      })
    )
    threads.agentRowChanged(doneRow)

    const afterDone = await threads.listSidebarChats({ worktreeId: WORKTREE })
    expect(afterDone.chats.map((c) => c.sessionId)).not.toContain(EPHEMERAL_ID)
    const archivedList = await threads.listSidebarChats({
      worktreeId: WORKTREE,
      includeArchived: true
    })
    expect(archivedList.chats).toEqual(
      expect.arrayContaining([expect.objectContaining({ sessionId: EPHEMERAL_ID, archived: true })])
    )
  })
})
