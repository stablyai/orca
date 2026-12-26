import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Bot } from '../../../shared/bot-types'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { BOT_HOME_NAME } from '../../../shared/bots/chats/bot-home-of'
import type { AgentSessionRecord } from '../../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionConversationView } from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import type { WorkspaceSessionState } from '../../../shared/workspace-session/workspace-session-state-types'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { setStructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { agentSessionRecordFixture } from '../../native-chat/testing/agent-session-record-test-fixture'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { OrcaRuntimeService } from '../../runtime/orca-runtime'
import { BOT_KICKOFF_METHODS } from '../../runtime/rpc/methods/bots-kickoff'

vi.mock('electron', () => ({
  BrowserWindow: { fromId: vi.fn(() => null) },
  webContents: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  app: { getPath: vi.fn(() => '/tmp') }
}))

const HOME = '54889ba4-947c-4531-8221-8ab6aea262a9'
const FOLDER_ID = 'bot-home-1'
const WORKSPACE_ID = folderWorkspaceKey(FOLDER_ID)

function makeWindowlessHeadlessRig(
  workspaceSession?: Partial<WorkspaceSessionState>,
  recordFields?: Partial<Omit<AgentSessionRecord, 'location' | 'sessionId'>>
) {
  const mail = new OrchestrationDb(':memory:')
  const botFields = {
    id: 'bot-1',
    name: 'Server Bot',
    folderWorkspaceId: FOLDER_ID,
    agent: 'codex',
    chatSessionId: HOME,
    chatAgent: 'codex'
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal Bot fields read by bots.chat.open and botHomeSessionId.
  const bot = botFields as unknown as Bot
  const folderWorkspace = { id: FOLDER_ID, name: 'Server Bot', path: '/srv/bots/server-bot' }
  const record = agentSessionConversationView(
    agentSessionRecordFixture({
      sessionId: HOME,
      provider: 'codex',
      ...recordFields,
      location: { workspaceId: WORKSPACE_ID }
    })
  )
  let tabId: string | null = `agent-session:${HOME}`
  const persistedSession: WorkspaceSessionState | null = workspaceSession
    ? {
        activeRepoId: null,
        activeWorktreeId: null,
        activeTabId: null,
        tabsByWorktree: {},
        terminalLayoutsByTabId: {},
        ...workspaceSession
      }
    : null
  const storeStub = {
    getSettings: () => ({ botsEnabled: true }),
    getBots: () => [bot],
    getFolderWorkspace: (id: string) => (id === FOLDER_ID ? folderWorkspace : undefined),
    getWorkspaceSession: () => persistedSession,
    getWorkspaceSessionHostIds: () => (persistedSession ? ['local'] : []),
    getRepo: () => undefined,
    getRepos: () => [],
    getProjectGroups: () => []
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal profile store stub for headless OrcaRuntimeService.
  const runtime = new OrcaRuntimeService(storeStub as never)
  Object.defineProperty(runtime, 'bots', {
    value: {
      assertEnabled: () => {},
      list: () => [bot],
      setChatSession: vi.fn()
    }
  })
  runtime.getOrchestrationDb = () => mail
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
        isSessionTabVisible: (id: string) => id === HOME && tabId !== null,
        isSessionTabRetired: (id: string) => id !== HOME || tabId === null
      }
    },
    getSessionTabId: (id: string) => (id === HOME ? tabId : null),
    setSessionTabVisibility: vi.fn(
      async (
        _sessionId: string,
        visible: boolean,
        requestedTabId?: string,
        options?: { capture?: (id: string | null) => void }
      ) => {
        tabId = visible ? (tabId ?? requestedTabId ?? `agent-session:${HOME}`) : null
        options?.capture?.(tabId)
      }
    ),
    onSessionsChanged: () => () => {},
    subscribeStatus: () => () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: structured session host stub modeling persisted visibility after restart.
  const host = hostFields as unknown as StructuredAgentSessionHost
  setStructuredAgentSessionHost(host)
  runtime.ensureStructuredAgentSessionHost = vi.fn(async () => {})
  return { bot, mail, runtime }
}

function openBotChatHandler() {
  const method = BOT_KICKOFF_METHODS.find((entry) => entry.name === 'bots.chat.open')
  if (!method) {
    throw new Error('bots.chat.open missing')
  }
  return method.handler
}

describe('windowless headless bot Home tab publication invariant', () => {
  afterEach(() => {
    setStructuredAgentSessionHost(null)
  })

  it('preserves persisted editor and terminal tabs when bots.chat.open runs before hydration on a headless restart', async () => {
    const rig = makeWindowlessHeadlessRig({
      openFilesByWorktree: {
        [WORKSPACE_ID]: [
          {
            filePath: '/srv/bots/server-bot/SOUL.md',
            relativePath: 'SOUL.md',
            worktreeId: WORKSPACE_ID,
            language: 'markdown'
          }
        ]
      },
      tabsByWorktree: {
        [WORKSPACE_ID]: [
          {
            id: 'term-1',
            ptyId: 'pty-persisted-1',
            worktreeId: WORKSPACE_ID,
            title: 'bash',
            customTitle: null,
            color: null,
            sortOrder: 0,
            createdAt: 1
          }
        ]
      }
    })
    try {
      await openBotChatHandler()(
        { botId: rig.bot.id },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.chat.open reads only runtime from RpcContext.
        { runtime: rig.runtime } as never
      )

      const after = await rig.runtime.listMobileSessionTabs(`id:${WORKSPACE_ID}`)
      expect(after.tabs.map((tab) => tab.type)).toEqual(['agent-session', 'terminal', 'markdown'])
      expect(after.tabs[0]).toEqual(expect.objectContaining({ sessionId: HOME, isPinned: true }))
    } finally {
      rig.mail.close()
    }
  })

  it('titles the owner’s Home tab by the bot’s name, so phones can tell the bots apart', async () => {
    // Orca names the owner's Home "Home"; a phone reads this list without the bot around it.
    const rig = makeWindowlessHeadlessRig(undefined, {
      conversationName: BOT_HOME_NAME,
      conversationNameSource: 'user'
    })
    try {
      await openBotChatHandler()(
        { botId: rig.bot.id },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.chat.open reads only runtime from RpcContext.
        { runtime: rig.runtime } as never
      )
      const after = await rig.runtime.listMobileSessionTabs(`id:${WORKSPACE_ID}`)
      const home = after.tabs.find((tab) => tab.type === 'agent-session')
      expect(home).toEqual(expect.objectContaining({ sessionId: HOME, title: 'Server Bot' }))
    } finally {
      rig.mail.close()
    }
  })

  it('keeps a Home the owner renamed themselves', async () => {
    const rig = makeWindowlessHeadlessRig(undefined, {
      conversationName: 'Standup',
      conversationNameSource: 'user'
    })
    try {
      await openBotChatHandler()(
        { botId: rig.bot.id },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: bots.chat.open reads only runtime from RpcContext.
        { runtime: rig.runtime } as never
      )
      const after = await rig.runtime.listMobileSessionTabs(`id:${WORKSPACE_ID}`)
      const home = after.tabs.find((tab) => tab.type === 'agent-session')
      expect(home).toEqual(expect.objectContaining({ sessionId: HOME, title: 'Standup' }))
    } finally {
      rig.mail.close()
    }
  })
})
