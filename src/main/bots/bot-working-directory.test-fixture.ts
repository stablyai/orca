import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { addMcpServers } from '../mcp-servers/mcp-host-list-add'
import { foundAgentSessionRecord } from '../runtime/agent-session/records/agent-session-record-founding'
import type { openTestAgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { BotController } from './bot-controller'
import { localBotHomeFilesystem } from './bot-home'
import { retireDeletedBotSessions } from './bot-session-tabs'
import { MCP_HOST_LIST_RELAY_OWNER } from './tool-relay/bot-tool-relay'
import { makeTestBot } from './bot.test-fixture'

export function makeSessionRecord(input: {
  sessionId: string
  workspaceId: string
  workspaceKind?: 'folder' | 'git-worktree'
  botId?: string
  launchDirectory?: string
  provider?: 'codex' | 'claude' | 'cursor'
  ownerPid?: number
  ownerStartTimeMs?: number
}): AgentSessionRecord {
  const base = foundAgentSessionRecord(
    {
      sessionId: input.sessionId,
      ...(input.botId ? { botId: input.botId } : {}),
      location: {
        executionHostId: 'local',
        wslDistro: null,
        workspaceId: input.workspaceId,
        workspaceKind: input.workspaceKind ?? 'folder'
      },
      provider: input.provider ?? 'codex',
      accountHome: {
        variable: (input.provider ?? 'codex') === 'claude' ? 'CLAUDE_CONFIG_DIR' : 'CODEX_HOME',
        path: '/tmp/orca-test-account-home'
      },
      ...(input.launchDirectory ? { launchDirectory: input.launchDirectory } : {})
    },
    { claimKeyId: 'claim-1', now: 1 }
  )
  return input.ownerPid === undefined
    ? base
    : {
        ...base,
        lease: {
          ...base.lease,
          claimStatus: 'live',
          ownerProcess: {
            hostId: 'local',
            pid: input.ownerPid,
            processStartTimeMs: input.ownerStartTimeMs ?? 1_000,
            spawnToken: 'spawn-1'
          }
        }
      }
}

export async function reservePersistedBotSession(
  store: Awaited<ReturnType<typeof openTestAgentSessionRecordStore>>,
  input: {
    sessionId: string
    botId: string
    worktreeKey: string
    launchDirectory: string
    rootDir: string
  }
): Promise<void> {
  await store.reserveOwner({
    sessionId: input.sessionId,
    botId: input.botId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: input.worktreeKey,
      workspaceKind: 'git-worktree'
    },
    provider: 'codex',
    accountHome: { variable: 'CODEX_HOME', path: join(input.rootDir, 'codex-home') },
    expectedFence: null,
    spawnToken: 'spawn-persist-1',
    claimKeyId: 'claim-1',
    handoffOperationId: null,
    probe: { outcome: 'indeterminate', reason: 'test' },
    operation: {
      callerKey: `bot:${input.botId}`,
      operationId: mintAgentSessionOperationId(1_700_000_000_000),
      fingerprint: 'fp-persist-1'
    },
    now: 1_700_000_000_000
  })
  await store.pinLaunchDirectory(input.sessionId, input.launchDirectory)
}

export function makeMemoryEditTurnItems(botHome: string): AgentJournalRenderItem[] {
  return [
    {
      itemId: 'i-1',
      revision: 1,
      sequence: 1,
      observedAt: 1,
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'remember small diffs' }],
        memorySource: 'Group Architecture'
      }
    },
    {
      itemId: 'i-2',
      revision: 1,
      sequence: 2,
      observedAt: 2,
      body: {
        kind: 'tool-call',
        name: 'Edit',
        input: {
          file_path: join(botHome, 'MEMORY.md'),
          new_string: '- 2026-11-02 ship small diffs'
        },
        state: 'completed'
      }
    }
  ]
}

export async function createMcpCallerTestHarness(input: {
  hostMcpFolder: string
  projectDir: string
  worktreeKey: string
}) {
  const [added, addedCmd] = await addMcpServers(
    [
      { name: 'linear', url: 'https://mcp.linear.app/mcp', headers: { authorization: 'Bearer s' } },
      { name: 'local-stdio', command: 'node', args: ['-v'] }
    ],
    { nameGiven: true },
    input.hostMcpFolder
  )
  const state: {
    botEnabled: boolean
    bots: Bot[]
    processRows: { pid: number; ppid: number; creationTimeMs?: number }[]
    pauseSecondLookup: (() => Promise<void>) | null
    lookupCalls: number
    grantedOwners: string[]
    generations: Map<string, number>
  } = {
    botEnabled: false,
    bots: [
      makeTestBot({
        id: 'bot-cursor',
        name: 'CursorBot',
        folder: 'cursor-bot',
        folderWorkspaceId: 'fw-cursor',
        agent: 'cursor',
        hostMcpServers: false
      })
    ],
    processRows: [
      { pid: 5000, ppid: 1, creationTimeMs: 1_000 },
      { pid: 5010, ppid: 5000, creationTimeMs: 1_005 },
      { pid: 5020, ppid: 5010, creationTimeMs: 1_010 },
      { pid: 6000, ppid: 1, creationTimeMs: 1_000 },
      { pid: 6010, ppid: 6000, creationTimeMs: 1_010 },
      { pid: 8000, ppid: 1, creationTimeMs: 1_000 },
      { pid: 8010, ppid: 8000, creationTimeMs: 1_015 },
      { pid: 7777, ppid: 1, creationTimeMs: 1_020 }
    ],
    pauseSecondLookup: null,
    lookupCalls: 0,
    grantedOwners: [],
    generations: new Map<string, number>([
      ['bot-cursor', 1],
      [MCP_HOST_LIST_RELAY_OWNER, 1]
    ])
  }
  const botRecord = makeSessionRecord({
    sessionId: 'sess-cursor-bot',
    workspaceId: input.worktreeKey,
    workspaceKind: 'git-worktree',
    botId: 'bot-cursor',
    launchDirectory: input.projectDir,
    provider: 'cursor',
    ownerPid: 5000
  })
  const normalRecord = makeSessionRecord({
    sessionId: 'sess-cursor-normal',
    workspaceId: input.worktreeKey,
    workspaceKind: 'git-worktree',
    provider: 'cursor',
    ownerPid: 6000
  })
  const relay = {
    hostRevocationGeneration: (owner: string) => state.generations.get(owner) ?? 0,
    grant: async (owner: string) => {
      state.grantedOwners.push(owner)
      return { origin: 'http://127.0.0.1:43123', token: `tok-${owner}` }
    }
  }
  const runtime = {
    bots: {
      enabled: () => true,
      list: () => state.bots.map((b) => ({ ...b, hostMcpServers: state.botEnabled }))
    },
    lookAround: { botOfLook: () => null, botOfTidyUp: () => null },
    ensureStructuredAgentSessionHost: async () => undefined,
    listLocalTerminalRootProcesses: async () => [
      { rootProcessId: 8000, worktreeId: input.worktreeKey }
    ]
  }
  const deps = {
    folder: input.hostMcpFolder,
    relay,
    records: [botRecord, normalRecord],
    readProcessParents: async () => {
      state.lookupCalls += 1
      if (state.lookupCalls === 2 && state.pauseSecondLookup) {
        await state.pauseSecondLookup()
      }
      return state.processRows
    }
  }
  return { added: added!, addedCmd: addedCmd!, state, runtime, deps }
}

export function createQueueIsolationHarness(botsRoot: string, rootDir: string) {
  const storedBots = new Map<string, Bot>([
    [
      'bot-a',
      makeTestBot({ id: 'bot-a', name: 'Alpha', folder: 'alpha', folderWorkspaceId: 'fw-a' })
    ],
    ['bot-b', makeTestBot({ id: 'bot-b', name: 'Beta', folder: 'beta', folderWorkspaceId: 'fw-b' })]
  ])
  let rejectBotARetire!: (err: Error) => void
  let notifyEntered!: () => void
  const botARetireEntered = new Promise<void>((resolve) => {
    notifyEntered = resolve
  })
  const controller = new BotController({
    getStore: () =>
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: exercises BotController queue isolation across bots.
      ({
        getSettings: () => ({ botsEnabled: true }),
        getBots: () => [...storedBots.values()],
        getProjectGroups: () => [],
        createProjectGroup: () => ({}),
        getFolderWorkspaces: () => [],
        saveBot: (entry: Bot) => storedBots.set(entry.id, entry),
        removeBot: (entry: Bot) => storedBots.delete(entry.id),
        updateFolderWorkspace: () => {},
        flush: async () => {}
      }) as never,
    notifyBotsWritten: () => {},
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: unused in update/delete test.
    createFolderWorkspace: async () => ({}) as never,
    deleteFolderWorkspace: async () => {},
    deleteBotAutomations: async () => {},
    retireBotSessions: (id) =>
      id === 'bot-a'
        ? new Promise<void>((_res, rej) => {
            rejectBotARetire = rej
            notifyEntered()
          })
        : Promise.resolve(),
    botsRoot: () => botsRoot,
    slackIconsRoot: () => join(rootDir, 'icons'),
    filesystem: localBotHomeFilesystem
  })
  return {
    storedBots,
    controller,
    botARetireEntered,
    rejectBotARetire: (err: Error) => rejectBotARetire(err)
  }
}

export async function runHungRetirementTimeoutProbe(worktreeKey: string): Promise<void> {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests retirement timeout when start hangs.
  const hostStub = {
    deps: {
      logger: { warn: () => {} },
      store: {
        listRecords: () => [
          makeSessionRecord({
            sessionId: 'sess-hung-start',
            workspaceId: worktreeKey,
            botId: 'bot-a'
          })
        ]
      }
    },
    hasSession: () => true,
    closeSession: async () => ({ stopped: false, whenStartEnds: new Promise<boolean>(() => {}) })
  } as never
  setStructuredAgentSessionHost(hostStub)
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closeStructuredAgentSessionChild uses registered host and runtime.hideSessionTab?.
    const emptyRuntime = {} as never
    await retireDeletedBotSessions(emptyRuntime, 'bot-a', { waitTimeoutMs: 25 })
  } finally {
    setStructuredAgentSessionHost(null)
  }
}
