import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import { AGENT_LAUNCH_RUNTIME_CAPABILITY } from '#shared/agent-launch/contracts/agent-launch-runtime-capability'
import {
  AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY,
  AGENT_SESSION_SIDEBAR_THREADS_RUNTIME_CAPABILITY
} from '#shared/agent-session/capabilities/structured-agent-session-surface-capabilities'
import { agentSessionConversationView } from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { AgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-record'
import { agentSessionRecordFixture } from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { chatPaneKey } from '#shared/agent-session/view/chat-pane-address'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import { BotGroupStore } from '../../../../../bots/groups/bot-group-store'
import {
  closeTestStores,
  createStore,
  testState
} from '../../../../../persistence/persistence-test-harness'
import { BotGroupDb } from '../../../../orchestration/db/bot-groups/bot-group-store-db'
import { loadBotSubsystems } from '../../../../construction/bot-subsystems-slot'
import SyncDatabase from '../../../../../sqlite/sync-database'
import { setStructuredAgentSessionHost } from '../../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { committedMobileSessionTabClose } from '../../../../session-lifecycle/close/mobile-session-tab-close-outcome'
import { ThreadsPart } from '../../../../threads/threads-part'
import type { ThreadsDeps } from '../../../../threads/threads-contract'
import type { ResolvedWorktree } from '../../../../workspaces/catalog/runtime-worktree-path-identity'
import { STRUCTURED_AGENT_SESSION_SIDEBAR_METHODS } from './structured-agent-session-sidebar'
import {
  call,
  clearStructuredHostStub,
  dispatcher,
  hostStub
} from '../protocol/structured-agent-session-rpc.test-fixture'
import { request } from '../protocol/structured-agent-session-rpc-client.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: () => testState.dir },
  safeStorage: { isEncryptionAvailable: () => false }
}))

const WORKTREE_MAIN = 'repo::/work/main'
const WORKTREE_OTHER = 'repo::/work/other'
const OPEN_SESSION = '11111111-1111-4111-8111-111111111111'
const CLOSED_SESSION = '22222222-2222-4222-8222-222222222222'
const OTHER_WT_SESSION = '33333333-3333-4333-8333-333333333333'
const FOREIGN_HOST_SESSION = '44444444-4444-4444-8444-444444444444'
const RUNNING_SESSION = '55555555-5555-4555-8555-555555555555'
const RETIRED_GROUP_SESSION = 'bot-group-member-retired'
const PARENT_SESSION = '77777777-7777-4777-8777-777777777777'

const PAIRED_CLI = {
  clientKind: 'runtime' as const,
  clientCapabilities: [
    AGENT_LAUNCH_RUNTIME_CAPABILITY,
    AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY,
    AGENT_SESSION_SIDEBAR_THREADS_RUNTIME_CAPABILITY
  ]
}

const MOBILE_SPOOFING_CLI = {
  clientKind: 'mobile' as const,
  clientCapabilities: [
    AGENT_SESSION_RENAME_ONLY_CLIENT_CAPABILITY,
    AGENT_SESSION_SIDEBAR_THREADS_RUNTIME_CAPABILITY
  ]
}

function readSessionIds(value: unknown): string[] {
  if (
    typeof value !== 'object' ||
    value === null ||
    !('chats' in value) ||
    !Array.isArray(value.chats)
  ) {
    return []
  }
  const ids: string[] = []
  for (const row of value.chats) {
    if (
      typeof row === 'object' &&
      row !== null &&
      'sessionId' in row &&
      typeof row.sessionId === 'string'
    ) {
      ids.push(row.sessionId)
    }
  }
  return ids
}

let db: SyncDatabase
let records: Map<string, AgentSessionRecord>
let visibleTabs: Set<string>
let statusRows: Map<string, AgentStatusIpcPayload>
let notifyThreadsChanged: ReturnType<typeof vi.fn<() => void>>
let emitClientEvent: ReturnType<typeof vi.fn<ThreadsDeps['events']['emitClientEvent']>>
let closeMobileSessionTab: ReturnType<
  typeof vi.fn<ThreadsDeps['tabClose']['closeMobileSessionTab']>
>
let threads: ThreadsPart
let installHostMock: ReturnType<typeof vi.fn>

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
      workspaceId: WORKTREE_MAIN,
      workspaceKind: 'git-worktree'
    },
    provider: 'claude',
    conversationName: `Chat ${sessionId.slice(0, 8)}`,
    lastTurn: {
      state: 'settled',
      outcome: 'success',
      at: 2000,
      prompt: `Prompt ${sessionId.slice(0, 8)}`
    },
    createdAt: 1000,
    updatedAt: 2000,
    lease: { ...base.lease, sessionId, claimStatus: 'released' },
    ...overrides
  }
}

function installFakeHost(): void {
  const host = hostStub()
  Object.assign(host.reads, {
    sessionAgent: vi.fn((sessionId: string) => records.get(sessionId)?.provider ?? null)
  })
  Reflect.set(host, 'readStatusSummary', () => null)
  Reflect.set(host.deps, 'store', {
    hostId: 'local',
    deletedChats: { hasSession: () => false },
    getOperationRow: vi.fn(() => null),
    getRecord: (id: string) => records.get(id) ?? null,
    getConversation: (id: string) => {
      const rec = records.get(id)
      return rec ? agentSessionConversationView(rec) : null
    },
    listConversations: () => [...records.values()].map(agentSessionConversationView),
    isSessionTabVisible: (id: string) => visibleTabs.has(id),
    listVisibleSessionIds: () => [...visibleTabs],
    getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [...visibleTabs] }),
    isSessionInBackground: () => false,
    isSessionTabRetired: (id: string) => !visibleTabs.has(id),
    listClearedFrom: () => [],
    latestClearedFrom: () => null
  })
  setStructuredAgentSessionHost(host)
}

function makeWorktree(id: string, path: string, branch: string, isMain: boolean): ResolvedWorktree {
  return {
    id,
    repoId: 'repo',
    path,
    head: 'abc123',
    branch,
    isBare: false,
    isMainWorktree: isMain,
    displayName: branch,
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
    git: { path, head: 'abc123', branch, isBare: false, isMainWorktree: isMain }
  }
}

function makeThreadsPart(): ThreadsPart {
  const runtimeStore = createStore()
  notifyThreadsChanged = vi.fn<() => void>()
  emitClientEvent = vi.fn<ThreadsDeps['events']['emitClientEvent']>()
  closeMobileSessionTab = vi.fn<ThreadsDeps['tabClose']['closeMobileSessionTab']>(
    async (_worktree, tabId) => {
      for (const id of visibleTabs) {
        if (tabId.includes(id)) {
          visibleTabs.delete(id)
          statusRows.delete(chatPaneKey(id))
        }
      }
      return committedMobileSessionTabClose({ forgetTabs: () => {} }, WORKTREE_MAIN, [tabId])
    }
  )

  const worktrees: ResolvedWorktree[] = [
    makeWorktree(WORKTREE_MAIN, '/work/main', 'main', true),
    makeWorktree(WORKTREE_OTHER, '/work/other', 'feat/other', false)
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
      emitClientEvent,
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
    mail: {
      orchestrationSenderNames: { agentRowNamer: () => () => null }
    },
    queries: {
      inspectTerminalProcess: vi.fn()
    },
    tabClose: {
      closeTerminal: vi.fn(),
      closeMobileSessionTab
    },
    ptyHost: {
      ptyController: null
    }
  }

  const part = new ThreadsPart(deps)
  part.start()
  return part
}

function invoke(method: string, params: unknown, client?: Parameters<typeof call>[2]) {
  return call(
    method,
    params,
    client,
    {
      parts: {
        orchestration: { getOrchestrationDb: () => ({ db, botGroups: new BotGroupDb(db) }) },
        chatHost: { ensureStructuredAgentSessionHost: installHostMock },
        threads
      }
    },
    STRUCTURED_AGENT_SESSION_SIDEBAR_METHODS
  )
}

beforeAll(() => loadBotSubsystems())

beforeEach(() => {
  testState.dir = mkdtempSync(join(tmpdir(), 'orca-sidebar-chat-rpc-'))
  db = new SyncDatabase(':memory:')
  const groupStore = new BotGroupStore(db)
  groupStore.put({
    id: 'group-1',
    name: 'Release',
    hostId: 'local',
    revision: 1,
    folder: '/work/release',
    folderWorkspaceId: 'folder:release',
    createdAt: 0,
    members: [],
    formerSessionIds: [RETIRED_GROUP_SESSION],
    replyMode: { kind: 'all' }
  })

  const now = Date.now()
  records = new Map([
    [
      OPEN_SESSION,
      makeRecord(OPEN_SESSION, {
        conversationName: 'Open main chat',
        updatedAt: now - 1000,
        lastTurn: { state: 'settled', outcome: 'success', at: now - 1000, prompt: 'Open prompt' }
      })
    ],
    [
      CLOSED_SESSION,
      makeRecord(CLOSED_SESSION, {
        provider: 'codex',
        conversationName: 'Closed subagent chat',
        launchedByAgent: true,
        parentSessionId: PARENT_SESSION,
        updatedAt: now - 2000,
        lastTurn: { state: 'settled', outcome: 'success', at: now - 2000, prompt: 'Closed prompt' }
      })
    ],
    [
      OTHER_WT_SESSION,
      makeRecord(OTHER_WT_SESSION, {
        location: {
          executionHostId: 'local',
          wslDistro: null,
          workspaceId: WORKTREE_OTHER,
          workspaceKind: 'git-worktree'
        },
        conversationName: 'Other worktree chat',
        updatedAt: now - 500,
        lastTurn: { state: 'settled', outcome: 'success', at: now - 500, prompt: 'Other prompt' }
      })
    ],
    [
      FOREIGN_HOST_SESSION,
      makeRecord(FOREIGN_HOST_SESSION, {
        location: {
          executionHostId: 'runtime:remote-1',
          wslDistro: null,
          workspaceId: WORKTREE_MAIN,
          workspaceKind: 'git-worktree'
        },
        conversationName: 'Remote host chat',
        updatedAt: now - 100
      })
    ],
    [
      RUNNING_SESSION,
      makeRecord(RUNNING_SESSION, {
        conversationName: 'Busy chat',
        updatedAt: now - 100,
        lastTurn: { state: 'open', at: now - 100, prompt: 'Still working' }
      })
    ]
  ])

  visibleTabs = new Set([OPEN_SESSION, OTHER_WT_SESSION, RUNNING_SESSION])
  statusRows = new Map([
    [
      chatPaneKey(OPEN_SESSION),
      {
        paneKey: chatPaneKey(OPEN_SESSION),
        worktreeId: WORKTREE_MAIN,
        connectionId: null,
        state: 'done',
        prompt: 'Open prompt',
        agentType: 'claude',
        receivedAt: now - 1000,
        stateStartedAt: now - 1000,
        turnStartedAt: now - 2000,
        structuredHost: 'owned'
      }
    ],
    [
      chatPaneKey(RUNNING_SESSION),
      {
        paneKey: chatPaneKey(RUNNING_SESSION),
        worktreeId: WORKTREE_MAIN,
        connectionId: null,
        state: 'working',
        prompt: 'Still working',
        agentType: 'claude',
        receivedAt: now - 100,
        stateStartedAt: now - 100,
        turnStartedAt: now - 100,
        structuredHost: 'owned'
      }
    ]
  ])

  threads = makeThreadsPart()
  installHostMock = vi.fn(async () => {
    installFakeHost()
  })
  installFakeHost()
})

afterEach(async () => {
  clearStructuredHostStub()
  await closeTestStores()
  db.close()
  rmSync(testState.dir, { recursive: true, force: true })
  vi.restoreAllMocks()
})

describe('agentSession.list / archive / unarchive RPC handlers', () => {
  it('lists open and closed sidebar chats for the target worktree, excludes foreign-host chats, and exposes provenance', async () => {
    const reply = await invoke('agentSession.list', { worktreeId: WORKTREE_MAIN }, PAIRED_CLI)
    expect(reply).toMatchObject({ ok: true })
    if (!reply.ok) {
      return
    }
    expect(reply.result).toMatchObject({
      chats: expect.arrayContaining([
        expect.objectContaining({
          sessionId: OPEN_SESSION,
          worktreeId: WORKTREE_MAIN,
          provider: 'claude',
          title: 'Open main chat',
          openTab: true,
          archived: false,
          ephemeral: false,
          launchedByAgent: false,
          parentSessionId: null
        }),
        expect.objectContaining({
          sessionId: CLOSED_SESSION,
          worktreeId: WORKTREE_MAIN,
          provider: 'codex',
          title: 'Closed subagent chat',
          openTab: false,
          archived: false,
          ephemeral: false,
          launchedByAgent: true,
          parentSessionId: PARENT_SESSION
        })
      ])
    })
    const ids = readSessionIds(reply.result)
    expect(ids).not.toContain(OTHER_WT_SESSION)
    expect(ids).not.toContain(FOREIGN_HOST_SESSION)
  })

  it('archives an open idle chat (closing tab without destroying record), hides it by default, includes with includeArchived, and restores via unarchive', async () => {
    const archived = await invoke('agentSession.archive', { sessionId: OPEN_SESSION }, PAIRED_CLI)
    expect(archived).toMatchObject({
      ok: true,
      result: {
        sessionId: OPEN_SESSION,
        worktreeId: WORKTREE_MAIN,
        archived: true,
        closed: true,
        alreadyArchived: false
      }
    })
    expect(records.has(OPEN_SESSION)).toBe(true)
    expect(visibleTabs.has(OPEN_SESSION)).toBe(false)
    expect(notifyThreadsChanged).toHaveBeenCalled()

    const defaultList = await invoke('agentSession.list', { worktreeId: WORKTREE_MAIN }, PAIRED_CLI)
    expect(defaultList).toMatchObject({ ok: true })
    if (defaultList.ok) {
      const ids = readSessionIds(defaultList.result)
      expect(ids).not.toContain(OPEN_SESSION)
      expect(ids).toContain(CLOSED_SESSION)
    }

    const withArchived = await invoke(
      'agentSession.list',
      { worktreeId: WORKTREE_MAIN, includeArchived: true },
      PAIRED_CLI
    )
    expect(withArchived).toMatchObject({
      ok: true,
      result: {
        chats: expect.arrayContaining([
          expect.objectContaining({ sessionId: OPEN_SESSION, archived: true, openTab: false })
        ])
      }
    })

    notifyThreadsChanged.mockClear()
    const restored = await invoke('agentSession.unarchive', { sessionId: OPEN_SESSION }, PAIRED_CLI)
    expect(restored).toMatchObject({
      ok: true,
      result: {
        sessionId: OPEN_SESSION,
        worktreeId: WORKTREE_MAIN,
        archived: false,
        alreadyUnarchived: false
      }
    })
    expect(notifyThreadsChanged).toHaveBeenCalled()

    const afterRestore = await invoke(
      'agentSession.list',
      { worktreeId: WORKTREE_MAIN },
      PAIRED_CLI
    )
    expect(afterRestore).toMatchObject({
      ok: true,
      result: {
        chats: expect.arrayContaining([
          expect.objectContaining({ sessionId: OPEN_SESSION, archived: false })
        ])
      }
    })
  })

  it('archives a closed-tab chat cleanly and refuses archiving a running chat', async () => {
    const archivedClosed = await invoke(
      'agentSession.archive',
      { sessionId: CLOSED_SESSION },
      PAIRED_CLI
    )
    expect(archivedClosed).toMatchObject({
      ok: true,
      result: {
        sessionId: CLOSED_SESSION,
        worktreeId: WORKTREE_MAIN,
        archived: true,
        closed: false,
        alreadyArchived: false
      }
    })

    const runningRefusal = await invoke(
      'agentSession.archive',
      { sessionId: RUNNING_SESSION },
      PAIRED_CLI
    )
    expect(runningRefusal).toMatchObject({
      ok: false,
      error: { message: 'thread_running' }
    })
  })

  it('refuses unknown, foreign-host, plugin, retired bot-group, and mobile-spoofing calls', async () => {
    await expect(
      invoke(
        'agentSession.archive',
        { sessionId: '99999999-9999-4999-8999-999999999999' },
        PAIRED_CLI
      )
    ).resolves.toMatchObject({
      ok: false,
      error: { message: 'agent_session_identity_required' }
    })

    await expect(
      invoke('agentSession.archive', { sessionId: FOREIGN_HOST_SESSION }, PAIRED_CLI)
    ).resolves.toMatchObject({
      ok: false,
      error: { message: 'agent_session_identity_required' }
    })

    await expect(
      invoke('agentSession.archive', { sessionId: OPEN_SESSION }, MOBILE_SPOOFING_CLI)
    ).resolves.toMatchObject({
      ok: false,
      error: { message: 'structured_agent_session_unsupported' }
    })

    const pluginDispatch = dispatcher(
      {
        parts: {
          orchestration: { getOrchestrationDb: () => ({ db, botGroups: new BotGroupDb(db) }) },
          chatHost: { ensureStructuredAgentSessionHost: installHostMock },
          threads
        }
      },
      STRUCTURED_AGENT_SESSION_SIDEBAR_METHODS
    )
    await expect(
      pluginDispatch.dispatch(request('agentSession.archive', { sessionId: OPEN_SESSION }), {
        plugin: { key: 'acme.helper', name: 'Acme Helper' }
      })
    ).resolves.toMatchObject({
      ok: false,
      error: { message: expect.stringContaining('Plugins cannot') }
    })

    clearStructuredHostStub()
    await expect(
      invoke('agentSession.archive', { sessionId: RETIRED_GROUP_SESSION }, PAIRED_CLI)
    ).resolves.toMatchObject({
      ok: false,
      error: { message: 'This bot is no longer a member of the group.' }
    })
    expect(installHostMock).not.toHaveBeenCalled()
  })
})
