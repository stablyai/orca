import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../shared/bot-types'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { PersistedMobileClientTabSelections } from '../../shared/orca-profiles/persisted-state-types'
import type { WorkspaceSessionState } from '../../shared/workspace-session/workspace-session-state-types'
import type { StructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../native-chat/testing/agent-session-record-test-fixture'
import { ClientSessionTabSelectionStore } from '../runtime/client/navigation/client-session-tab-selection'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrcaRuntimeService } from '../runtime/orca-runtime'
import { BOT_KICKOFF_METHODS } from '../runtime/rpc/methods/bots-kickoff'
import { botHomeMailSession } from './bot-mail-chat'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

const HOME = '54889ba4-947c-4531-8221-8ab6aea262a9'
const FOLDER_ID = 'bot-home-1'
const WORKSPACE_ID = folderWorkspaceKey(FOLDER_ID)

function makeFleetHeadlessRig(workspaceCount: number) {
  const mail = new OrchestrationDb(':memory:')
  const botFields = {
    id: 'bot-1',
    name: 'Server Bot',
    folderWorkspaceId: FOLDER_ID,
    agent: 'codex',
    chatSessionId: HOME,
    chatAgent: 'codex'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Bot fields read by bots.chat.open and botHomeMailSession.
  const bot = botFields as unknown as Bot
  const folderWorkspace = { id: FOLDER_ID, name: 'Server Bot', path: '/srv/bots/server-bot' }
  const record = agentSessionConversationView(
    agentSessionRecordFixture({
      sessionId: HOME,
      provider: 'codex',
      location: { workspaceId: WORKSPACE_ID }
    })
  )
  const tabsByWorktree: WorkspaceSessionState['tabsByWorktree'] = {}
  const clientSelections: PersistedMobileClientTabSelections = { 'phone-1': {}, 'phone-2': {} }
  for (let i = 0; i < workspaceCount; i += 1) {
    const worktreeId = `repo-1::/srv/w-${i}`
    tabsByWorktree[worktreeId] = [
      {
        id: `term-${i}`,
        ptyId: `pty-${i}`,
        worktreeId,
        title: 'zsh',
        customTitle: null,
        color: null,
        sortOrder: 0,
        createdAt: 1
      }
    ]
    clientSelections['phone-1'][worktreeId] = {
      activeGroupId: null,
      activeTabId: `term-${i}`,
      activeTabIdByGroupId: {}
    }
    clientSelections['phone-2'][worktreeId] = {
      activeGroupId: null,
      activeTabId: `term-${i}`,
      activeTabIdByGroupId: {}
    }
  }
  const persistedSession: WorkspaceSessionState = {
    activeRepoId: null,
    activeWorktreeId: null,
    activeTabId: null,
    tabsByWorktree,
    terminalLayoutsByTabId: {}
  }
  const storeStub = {
    getSettings: () => ({ botsEnabled: true }),
    getBots: () => [bot],
    getFolderWorkspace: (id: string) => (id === FOLDER_ID ? folderWorkspace : undefined),
    getWorkspaceSession: () => persistedSession,
    getWorkspaceSessionHostIds: () => ['local'],
    getMobileClientTabSelections: () => clientSelections,
    getRepo: () => undefined,
    getRepos: () => [],
    getProjectGroups: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal profile store stub for headless OrcaRuntimeService perf contract.
  const runtime = new OrcaRuntimeService(storeStub as never)
  Object.defineProperty(runtime, 'bots', {
    value: {
      assertEnabled: () => {},
      list: () => [bot],
      setChatSession: vi.fn()
    }
  })
  runtime.getOrchestrationDb = () => mail
  const setSessionTabVisibility = vi.fn(async () => {})
  const revision = {}
  const hostFields = {
    deps: {
      logger: { warn: vi.fn() },
      store: {
        getConversation: (id: string) => (id === HOME ? record : null),
        listConversations: () => [record],
        getRecord: (id: string) => (id === HOME ? record : null),
        listRecords: () => [record],
        lineageRevision: () => revision,
        isSessionTabVisible: (id: string) => id === HOME,
        isSessionTabRetired: (id: string) => id !== HOME
      }
    },
    getSessionTabId: (id: string) => (id === HOME ? `agent-session:${HOME}` : null),
    setSessionTabVisibility,
    onSessionsChanged: () => () => {},
    subscribeStatus: () => () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structured session host stub modeling persisted visibility after restart.
  const host = hostFields as unknown as StructuredAgentSessionHost
  setStructuredAgentSessionHost(host)
  runtime.ensureStructuredAgentSessionHost = vi.fn(async () => {})
  return { bot, mail, runtime, setSessionTabVisibility }
}

function openBotChatHandler() {
  const method = BOT_KICKOFF_METHODS.find((entry) => entry.name === 'bots.chat.open')
  if (!method) {
    throw new Error('bots.chat.open missing')
  }
  return method.handler
}

describe('bot Home tab publication performance contracts', () => {
  afterEach(() => {
    setStructuredAgentSessionHost(null)
    vi.restoreAllMocks()
  })

  it('repairs a missing Home tab with zero durable tab-index reloads and zero full-partition clones at 750 workspaces, then zero projections on reopen and mail', async () => {
    const rig = makeFleetHeadlessRig(750)
    const cloneSpy = vi.spyOn(globalThis, 'structuredClone')
    const publishSpy = vi.spyOn(rig.runtime, 'publishStructuredAgentSessionTab')
    const projectSpy = vi.spyOn(rig.runtime, 'projectStructuredAgentSessionTab')
    try {
      await openBotChatHandler()(
        { botId: rig.bot.id },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.chat.open reads only runtime from RpcContext.
        { runtime: rig.runtime } as never
      )
      expect(projectSpy).toHaveBeenCalledTimes(1)
      expect(publishSpy).toHaveBeenCalledTimes(0)
      expect(rig.setSessionTabVisibility).toHaveBeenCalledTimes(0)
      expect(cloneSpy).toHaveBeenCalledTimes(0)

      await openBotChatHandler()(
        { botId: rig.bot.id },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.chat.open reads only runtime from RpcContext.
        { runtime: rig.runtime } as never
      )
      for (let i = 0; i < 20; i += 1) {
        expect(await botHomeMailSession(rig.runtime, rig.bot)).toBe(HOME)
      }
      expect(projectSpy).toHaveBeenCalledTimes(1)
      expect(publishSpy).toHaveBeenCalledTimes(0)
      expect(rig.setSessionTabVisibility).toHaveBeenCalledTimes(0)
      expect(cloneSpy).toHaveBeenCalledTimes(0)
    } finally {
      rig.mail.close()
    }
  })

  it('reuses the cached session index across version-only snapshot replacements with unchanged tabs', () => {
    const rig = makeFleetHeadlessRig(10)
    try {
      const tabs = [
        {
          type: 'agent-session' as const,
          id: `agent-session:${HOME}`,
          title: 'Codex',
          sessionId: HOME,
          agent: 'codex' as const,
          isActive: true
        }
      ]
      const base = {
        worktree: WORKSPACE_ID,
        publicationEpoch: 'structured:1',
        snapshotVersion: 1,
        activeGroupId: `group:${WORKSPACE_ID}`,
        activeTabId: `agent-session:${HOME}`,
        activeTabType: 'agent-session' as const,
        tabGroups: [
          {
            id: `group:${WORKSPACE_ID}`,
            activeTabId: `agent-session:${HOME}`,
            tabOrder: [`agent-session:${HOME}`]
          }
        ],
        tabs
      }
      rig.runtime.mobileSessionTabsByWorktree.set(WORKSPACE_ID, base)
      const iterSpy = vi.spyOn(tabs, Symbol.iterator)
      expect(rig.runtime.hasPublishedStructuredAgentSessionTab(WORKSPACE_ID, HOME)).toBe(true)
      expect(iterSpy).toHaveBeenCalledTimes(1)

      for (let version = 2; version <= 20; version += 1) {
        rig.runtime.mobileSessionTabsByWorktree.set(WORKSPACE_ID, {
          ...base,
          snapshotVersion: version
        })
        iterSpy.mockClear()
        expect(rig.runtime.hasPublishedStructuredAgentSessionTab(WORKSPACE_ID, HOME)).toBe(true)
        expect(iterSpy).toHaveBeenCalledTimes(0)
      }
    } finally {
      rig.mail.close()
    }
  })

  it('reopens a Home tab with zero visits to unrelated closed workspaces at N and 10N', () => {
    for (const worktreeCount of [750, 7500]) {
      const store = new ClientSessionTabSelectionStore()
      const persisted: PersistedMobileClientTabSelections = { 'phone-1': {}, 'phone-2': {} }
      for (let i = 0; i < worktreeCount; i += 1) {
        const worktreeId = `repo-1::/srv/w-${i}`
        persisted['phone-1'][worktreeId] = {
          activeGroupId: null,
          activeTabId: `term-${i}`,
          activeTabIdByGroupId: {}
        }
        persisted['phone-2'][worktreeId] = {
          activeGroupId: null,
          activeTabId: `term-${i}`,
          activeTabIdByGroupId: {}
        }
      }
      store.hydrate(persisted)
      for (let i = 0; i < worktreeCount; i += 1) {
        store.forgetTabs(`repo-1::/srv/w-${i}`, [`closed-${i}`])
      }
      const mapGetSpy = vi.spyOn(Map.prototype, 'get')
      store.reopenForAllClients(WORKSPACE_ID, `agent-session:${HOME}`)
      // Only a single identity-bucket lookup on closedIndex.byIdentity — zero client/worktree visits.
      expect(mapGetSpy.mock.calls.length).toBeLessThanOrEqual(2)
      mapGetSpy.mockRestore()
    }
  })
})
