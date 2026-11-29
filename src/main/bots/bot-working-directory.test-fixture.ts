import { join } from 'node:path'
import type { Bot } from '../../shared/bot-types'
import type { AgentJournalRenderItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import { agentSessionConversationView } from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import { foundAgentSessionRecord } from '../runtime/agent-session/records/agent-session-record-founding'
import type { openTestAgentSessionRecordStore } from '../runtime/agent-session/records/agent-session-record-store-test-harness'
import { mintAgentSessionOperationId } from '../runtime/orchestration/mailbox/structured-pointer/structured-pointer-operation-id'
import { setStructuredAgentSessionHost } from '../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { BotController } from './bot-controller'
import { localBotHomeFilesystem } from './bot-home'
import { retireDeletedBotSessions } from './bot-session-tabs'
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
  const record = makeSessionRecord({
    sessionId: 'sess-hung-start',
    workspaceId: worktreeKey,
    botId: 'bot-a',
    ownerPid: 9999
  })
  const view = agentSessionConversationView(record)
  let closeCalled = false
  let startWaitEntered = false
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests retirement timeout when start hangs.
  const hostStub = {
    deps: {
      logger: { warn: () => {} },
      store: {
        listRecords: () => [record],
        getConversation: (sessionId: string) => (sessionId === record.sessionId ? view : null)
      }
    },
    hasSession: () => true,
    reads: {
      agentStarting: () => true,
      startWindingDown: () => false,
      startAttemptsEnded: () => {
        startWaitEntered = true
        return new Promise<void>(() => {})
      }
    },
    getSessionTabId: () => null,
    close: async () => {
      closeCalled = true
    }
  } as never
  setStructuredAgentSessionHost(hostStub)
  try {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: closeStructuredAgentSessionChild uses registered host and runtime tab helpers best-effort.
    const emptyRuntime = {} as never
    try {
      await retireDeletedBotSessions(emptyRuntime, 'bot-a', { waitTimeoutMs: 25 })
    } catch (error) {
      if (!closeCalled || !startWaitEntered) {
        throw new Error('hung_retirement_probe_stub_incomplete')
      }
      throw error
    }
  } finally {
    setStructuredAgentSessionHost(null)
  }
}
