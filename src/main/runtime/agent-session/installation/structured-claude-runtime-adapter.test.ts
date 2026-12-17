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
  agentSessionProviderHandleKey,
  claudeProviderHandle,
  claudeProviderHandleLeafUuid
} from '../../../../shared/agent-session/lifecycle/provider-handles/agent-session-provider-handle-encoding'
import { agentSessionRefusalError } from '../../../../shared/agent-session/failures/agent-session-wire-refusals'
import type { ClaudeStreamJsonConnection } from '../../../claude/claude-stream-json-connection'
import type { ClaudeStructuredLaunch } from '../../../claude/structured/launch/claude-structured-launch-resolution'
import { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../../../native-chat/agent-session-journal/journal-sql-worker-bundle.test-fixture'
import { recordingStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { readDeletedChats } from '../records/agent-session-record-forgets'
import { AgentSessionRecordStore } from '../records/agent-session-record-store'
import {
  claudeProviderForkWriter,
  createStructuredClaudeRuntimeAdapter,
  isClaudeForkRefusal
} from './structured-claude-runtime-adapter'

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

describe('claudeProviderForkWriter', () => {
  const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`

  it('forks each successor from the committed head, only under its own fence and predecessor', async () => {
    const { store } = await openRealStore(root)
    const head = claudeProviderHandle(id(1), 'leaf-1')
    const fence = await seedClaudeChat(store, 'chat-fork', head)
    const fork = claudeProviderForkWriter(store)
    const chain = () => store.getRecord('chat-fork')!.providerHandleChain
    const input = (successor: number, predecessor: number, at = fence) => ({
      sessionId: 'chat-fork',
      providerSessionId: id(successor),
      predecessorId: id(predecessor),
      fence: at
    })

    expect(await fork(input(2, 1, fence + 1))).toBe('refused')
    expect(await fork(input(2, 9))).toBe('refused')
    expect(chain()).toHaveLength(1)

    expect(await fork(input(2, 1))).toBe('forked')
    // A retry of a fork that already committed.
    expect(await fork(input(2, 1))).toBe('forked')
    expect(await fork(input(3, 2))).toBe('forked')
    expect(
      chain().map((link) => [
        link.origin,
        link.handle.nativeId,
        link.forkedFromKey,
        link.mintedAtFence
      ])
    ).toEqual([
      ['created', id(1), undefined, fence],
      ['forked', id(2), agentSessionProviderHandleKey(head), fence],
      ['forked', id(3), agentSessionProviderHandleKey(claudeProviderHandle(id(2), null)), fence]
    ])
  })

  it('refuses, without writing, a fork past a chain of only identity links', async () => {
    const { store } = await openRealStore(root)
    const fence = await seedClaudeChat(store, 'chat-full', claudeProviderHandle(id(0), null))
    const fork = claudeProviderForkWriter(store)
    const input = (n: number) => ({
      sessionId: 'chat-full',
      providerSessionId: id(n),
      predecessorId: id(n - 1),
      fence
    })
    for (let n = 1; n < 256; n += 1) {
      expect(await fork(input(n))).toBe('forked')
    }
    expect(store.getRecord('chat-full')!.providerHandleChain).toHaveLength(256)

    expect(await fork(input(256))).toBe('refused')
    expect(store.getRecord('chat-full')!.providerHandleChain).toHaveLength(256)
  })

  it('treats only deterministic store refusals as permanent', () => {
    expect(isClaudeForkRefusal(new Error('agent_session_provider_handle_chain_overflow'))).toBe(
      true
    )
    expect(
      isClaudeForkRefusal(
        agentSessionRefusalError('agent_session_ownership_unknown', { reason: 'leaseMoved' })
      )
    ).toBe(true)
    expect(isClaudeForkRefusal(new Error('agent_session_conflict'))).toBe(false)
    expect(isClaudeForkRefusal(new Error('SQLITE_IOERR: disk I/O error'))).toBe(false)
  })
})
