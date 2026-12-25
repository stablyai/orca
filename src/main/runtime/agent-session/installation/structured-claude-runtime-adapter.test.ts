// @orca-isolated-worker -- Suite opens real SQLite journal workers in temporary state dirs.
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  agentSessionProviderHandleChainHead,
  type AgentSessionProviderHandle
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle'
import {
  claudeProviderHandle,
  claudeProviderHandleLeafUuid
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import type { ClaudeStreamJsonConnection } from '../../../claude/claude-stream-json-connection'
import type { ClaudeStructuredLaunch } from '../../../claude/structured/launch/claude-structured-launch-resolution'
import { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../../../native-chat/agent-session-journal/sql-writer/journal-sql-worker-bundle.test-fixture'
import { recordingStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { readDeletedChats } from '../records/agent-session-record-forgets'
import { AgentSessionRecordStore } from '../records/agent-session-record-store'
import { createStructuredClaudeRuntimeAdapter } from './structured-claude-runtime-adapter'

const NOW = 1_800_000_000_000

let root: string
let counter = 0
const openDatabases = new Set<JournalSqlDatabase>()

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-claude-runtime-adapter-'))
})

afterEach(async () => {
  vi.restoreAllMocks()
  await Promise.all([...openDatabases].map((db) => db.close().catch(() => undefined)))
  openDatabases.clear()
  await rm(root, { recursive: true, force: true })
})

async function openRealStore(directory: string, mode: 'install' | 'observe' = 'install') {
  const journalDatabase = await JournalSqlDatabase.open(directory, {
    writerPath: journalSqlWorkerPath(),
    readerPath: journalSqlReaderPath(),
    onMaintenanceError: () => {}
  })
  openDatabases.add(journalDatabase)
  const store = AgentSessionRecordStore.open({
    journalDatabase,
    records:
      mode === 'observe'
        ? await journalDatabase.loadRecords()
        : await journalDatabase.installRecords(),
    hostId: 'local',
    legacySessionTabIds: [],
    deletedChats: await readDeletedChats(journalDatabase),
    teammateHomeBots: () => []
  })
  return { journalDatabase, store }
}

async function seedClaudeChat(
  store: AgentSessionRecordStore,
  sessionId: string,
  handle: AgentSessionProviderHandle | null
): Promise<number> {
  counter += 1
  const reserved = await store.reserveOwner({
    sessionId,
    location: {
      executionHostId: 'local',
      wslDistro: null,
      workspaceId: 'workspace-1',
      workspaceKind: 'git-worktree'
    },
    provider: 'claude',
    accountHome: { variable: 'CLAUDE_CONFIG_DIR', path: '/tmp/test-home' },
    expectedFence: null,
    spawnToken: `spawn-${counter}`,
    claimKeyId: 'key-1',
    handoffOperationId: null,
    probe: { outcome: 'reservation-unused' },
    operation: {
      callerKey: 'client-1',
      operationId: `${NOW}-${String(counter).padStart(32, '0')}`,
      fingerprint: `fp-${counter}`
    },
    now: NOW
  })
  const fence = reserved.record.lease.runtimeFence
  await store.commitProcessIdentity({
    sessionId,
    fence,
    process: {
      hostId: 'local',
      pid: 5000 + counter,
      processStartTimeMs: NOW,
      spawnToken: `spawn-${counter}`
    },
    now: NOW
  })
  await store.proveOwner({
    sessionId,
    fence,
    launchAccount: { kind: 'untracked' },
    ...(handle
      ? {
          link: {
            linkId: `link-${counter}`,
            handle,
            origin: 'created',
            mintedAtFence: fence,
            observedAt: NOW
          }
        }
      : {}),
    now: NOW
  })
  return fence
}

function makeFakeClaudeLaunch(
  providerSessionId: string,
  resumeLeafUuid: string | null
): ClaudeStructuredLaunch {
  return {
    providerSessionId,
    resumeLeafUuid,
    resumesTranscript: false,
    continuesChain: resumeLeafUuid !== null,
    pathToClaudeCodeExecutable: '/bin/echo',
    prefixArgs: [],
    options: {},
    cwd: root,
    env: {},
    claudeConfigDir: root,
    cliFlag: async () => 'unknown'
  }
}

function makeFakeClaudeConnection(pid: number): ClaudeStreamJsonConnection {
  let closed = false
  let exitVerdict: ClaudeStreamJsonConnection['exitVerdict'] = { root: 'live', tree: 'live' }
  const connection = {
    pid,
    get closed() {
      return closed
    },
    get exitVerdict() {
      return exitVerdict
    },
    spawned: Promise.resolve(),
    initializationResult: () => Promise.resolve({ models: [], commands: [] }),
    getContextUsage: () => Promise.resolve(null),
    getSettings: () => Promise.resolve({}),
    sendControl: () => Promise.resolve({}),
    sendUserMessage: () => Promise.resolve(),
    close: async () => {
      closed = true
      exitVerdict = { root: 'exited', tree: 'exited' }
      return true
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake implements every method exercised by ClaudeStructuredSessionAdapter acquire/open/close.
  return connection as unknown as ClaudeStreamJsonConnection
}

describe('createStructuredClaudeRuntimeAdapter persistHandle on close', () => {
  it('skips close resume-point persistence for a never-started Claude chat while still advancing a started one', async () => {
    const { journalDatabase, store } = await openRealStore(root)
    const logging = recordingStructuredAgentSessionLogger()
    const neverStartedFence = await seedClaudeChat(store, 'claude-never-started', null)
    const startedFence = await seedClaudeChat(
      store,
      'claude-started',
      claudeProviderHandle('claude-provider-started', 'leaf-1')
    )
    let nextPid = 9400
    const adapter = createStructuredClaudeRuntimeAdapter({
      store,
      resolveWorkspacePath: async () => root,
      resolveLaunch: async ({ identity }) =>
        identity.sessionId === 'claude-never-started'
          ? makeFakeClaudeLaunch('claude-provider-never-started', null)
          : makeFakeClaudeLaunch('claude-provider-started', 'leaf-2'),
      openClaudeConnection: async () => makeFakeClaudeConnection(nextPid++),
      readProcessStartTime: async () => NOW,
      onLifecycleEvent: () => {},
      logger: logging.logger
    })

    const neverStartedAcq = await adapter.acquire({
      identity: {
        sessionId: 'claude-never-started',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      },
      fence: neverStartedFence,
      spawnToken: 'spawn-never-started'
    })
    await adapter.open({
      sessionId: 'claude-never-started',
      fence: neverStartedFence,
      acquisitionGeneration: neverStartedAcq.acquisitionGeneration,
      signal: new AbortController().signal
    })

    const startedAcq = await adapter.acquire({
      identity: {
        sessionId: 'claude-started',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: claudeProviderHandle('claude-provider-started', 'leaf-1')
      },
      fence: startedFence,
      spawnToken: 'spawn-started'
    })
    await adapter.open({
      sessionId: 'claude-started',
      fence: startedFence,
      acquisitionGeneration: startedAcq.acquisitionGeneration,
      signal: new AbortController().signal
    })

    const updateSpy = vi.spyOn(store, 'updateRecord')
    await adapter.closeAll()
    await adapter.drainPendingWrites()
    await journalDatabase.close()
    openDatabases.delete(journalDatabase)

    expect(logging.entries).toEqual([])
    expect(updateSpy.mock.calls.map(([id]) => id)).toEqual(['claude-started'])

    const reopened = await openRealStore(root, 'observe')
    expect(
      agentSessionProviderHandleChainHead(
        reopened.store.getRecord('claude-never-started')!.providerHandleChain
      )
    ).toBeNull()
    const startedHead = agentSessionProviderHandleChainHead(
      reopened.store.getRecord('claude-started')!.providerHandleChain
    )
    expect(startedHead && claudeProviderHandleLeafUuid(startedHead.handle)).toBe('leaf-2')
  })
})
