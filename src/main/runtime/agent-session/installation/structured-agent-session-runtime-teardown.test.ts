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
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-host'
import { recordingStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-logger.test-fixture'
import { JournalSqlDatabase } from '../../../native-chat/agent-session-journal/database/journal-sql-database'
import {
  journalSqlReaderPath,
  journalSqlWorkerPath
} from '../../../native-chat/agent-session-journal/journal-sql-worker-bundle.test-fixture'
import type { ClaudeStreamJsonConnection } from '../../../claude/claude-stream-json-connection'
import { ClaudeStructuredSessionAdapter } from '../../../claude/structured/claude-structured-session-adapter'
import type { ClaudeStructuredLaunch } from '../../../claude/structured/launch/claude-structured-launch-resolution'
import { claudeProviderHandleLink } from '../../../claude/structured/lifecycle/claude-structured-owner-identity'
import { piScriptedChild } from '../../../pi/rpc/pi-scripted-child.test-fixture'
import { PiRpcSessionAdapter } from '../../../pi/rpc/rpc-session-adapter'
import { AcpStructuredChildren } from '../../../acp/session/children/acp-structured-child-lifecycle'
import type { AcpStructuredChild } from '../../../acp/session/children/acp-structured-child'
import { syncAcpResumeCursor } from '../../../acp/options/acp-resume-cursor-sync'
import { AgentSessionRecordStore } from '../records/agent-session-record-store'
import { readDeletedChats } from '../records/agent-session-record-forgets'
import { createStructuredClaudeRuntimeAdapter } from './structured-claude-runtime-adapter'
import {
  createPendingWritesDrainer,
  tearDownRuntime,
  type InstalledRuntime
} from './structured-agent-session-runtime-teardown'

const NOW = 1_800_000_000_000

let root: string
let counter = 0
const openDatabases = new Set<JournalSqlDatabase>()

beforeEach(async () => {
  root = await mkdtemp(join(tmpdir(), 'orca-runtime-teardown-drain-'))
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

async function seedLiveChat(
  store: AgentSessionRecordStore,
  sessionId: string,
  provider: 'claude' | 'pi',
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
    provider,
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

function makeFakeClaudeConnection(options: {
  pid: number
  onMessage?: (message: Record<string, unknown>) => void
  onClose?: () => void
}): ClaudeStreamJsonConnection & { emitMessage: (message: Record<string, unknown>) => void } {
  let closed = false
  let exitVerdict: ClaudeStreamJsonConnection['exitVerdict'] = { root: 'live', tree: 'live' }
  const connection = {
    pid: options.pid,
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
      options.onClose?.()
      return true
    },
    emitMessage: (message: Record<string, unknown>) => options.onMessage?.(message)
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test fake implements every method exercised by ClaudeStructuredSessionAdapter acquire/open/close.
  return connection as unknown as ClaudeStreamJsonConnection & {
    emitMessage: (message: Record<string, unknown>) => void
  }
}

function makeInstalledRuntime(input: {
  journalDatabase: JournalSqlDatabase
  store: AgentSessionRecordStore
  adapter: { closeAll: () => Promise<void>; drainPendingWrites?: () => Promise<void> }
  extraAdapters?: readonly { drainPendingWrites?: () => Promise<void> }[]
  waitForRecovery?: () => Promise<void>
  logger: ReturnType<typeof recordingStructuredAgentSessionLogger>['logger']
}): InstalledRuntime {
  const { journalDatabase, store, adapter, extraAdapters = [], waitForRecovery, logger } = input
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tearDownRuntime only invokes stopDelivery, flushAllStreamedEvents, drainStatusWrites, and reads deps.logger.
  const host = {
    deps: { logger },
    stopDelivery: () => {},
    flushAllStreamedEvents: async () => {},
    drainStatusWrites: async () => {}
  } as unknown as StructuredAgentSessionHost
  return {
    host,
    adapter,
    journalDatabase,
    waitForRecovery: waitForRecovery ?? (async () => {}),
    drainPendingWrites: createPendingWritesDrainer([adapter, ...extraAdapters], store, logger)
  }
}

function makePiJournalSink(
  cursor: () => Promise<{ epoch: string; sequence: number }>
): StructuredAgentSessionEventSink {
  const initialCursor = { epoch: 'epoch-1', sequence: 0 }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Pi catch-up and capture read only these six read methods.
  const reads = {
    cursor,
    physicalCursor: async () => initialCursor,
    hasItems: async () => false,
    input: async () => ({ submissions: [], latestReceiptSequence: 0 }),
    visitItems: async () => {},
    historyItems: async () => []
  } as unknown as NonNullable<
    ReturnType<NonNullable<StructuredAgentSessionEventSink['journalHistory']>>
  >['reads']
  const historyView = {
    cursor: () => initialCursor,
    reads,
    readInOrder: async <T>(read: (historyReads: typeof reads) => T | Promise<T>) => read(reads)
  }
  return {
    appendItem: () => {},
    appendTombstone: () => {},
    publish: () => {},
    tryAppendTransition: (transition) => {
      transition.onResolved?.(
        transition.steps.map(() => ({ kind: 'committed' as const, wrote: true }))
      )
      transition.onPublished?.()
      return { accepted: true }
    },
    written: async () => ({ ok: true }),
    journalHistory: () => historyView
  }
}

function scriptedPiChildDeps() {
  const child = piScriptedChild()
  child.holdHandshakes = false
  const { resolvePiLaunch, openPiConnection, readProcessStartTime } = child.deps
  if (!resolvePiLaunch || !openPiConnection) {
    throw new Error('Pi scripted child missing launch/open deps')
  }
  return { resolvePiLaunch, openPiConnection, readProcessStartTime }
}

async function openScriptedPiSession(
  adapter: PiRpcSessionAdapter,
  sessionId: string,
  events: StructuredAgentSessionEventSink
) {
  const acq = await adapter.acquire({
    identity: {
      sessionId,
      workspaceId: 'workspace-1',
      hostId: 'local',
      agent: 'pi',
      providerHandle: null
    },
    fence: 1,
    spawnToken: `spawn-${sessionId}`,
    events
  })
  return adapter.open({
    sessionId,
    fence: 1,
    acquisitionGeneration: acq.acquisitionGeneration,
    signal: new AbortController().signal
  })
}

describe('tearDownRuntime pending write drain', () => {
  it('drains async Claude close resume-point writes before closing the journal and skips idle writes', async () => {
    const { journalDatabase, store } = await openRealStore(root)
    const logging = recordingStructuredAgentSessionLogger()
    const asyncFence = await seedLiveChat(
      store,
      'claude-async',
      'claude',
      claudeProviderHandle('claude-provider-async', null)
    )
    const idleFence = await seedLiveChat(
      store,
      'claude-idle',
      'claude',
      claudeProviderHandle('claude-provider-idle', 'leaf-idle')
    )

    const persistCalls: string[] = []
    const writtenGate = Promise.withResolvers<{ ok: true }>()
    const connections = new Map<string, ReturnType<typeof makeFakeClaudeConnection>>()
    let nextPid = 9000

    const adapter = new ClaudeStructuredSessionAdapter({
      resolveLaunch: async ({ identity }) =>
        identity.sessionId === 'claude-async'
          ? makeFakeClaudeLaunch('claude-provider-async', null)
          : makeFakeClaudeLaunch('claude-provider-idle', 'leaf-idle'),
      openConnection: async (_launch, handlers) => {
        const pid = nextPid++
        const conn = makeFakeClaudeConnection({
          pid,
          onMessage: handlers?.onMessage,
          onClose: () => {
            if (connections.get('claude-async') === conn) {
              setTimeout(() => writtenGate.resolve({ ok: true }), 15)
            }
          }
        })
        connections.set(connections.has('claude-async') ? 'claude-idle' : 'claude-async', conn)
        return conn
      },
      readProcessStartTime: async () => NOW,
      logger: logging.logger,
      persistHandle: async ({ sessionId, providerSessionId, leafUuid, fence }) => {
        persistCalls.push(sessionId)
        const currentFence = store.getRecord(sessionId)?.lease.runtimeFence ?? fence
        await store.updateRecord(sessionId, {
          kind: 'provider-handle',
          args: {
            fence: currentFence,
            link: claudeProviderHandleLink({
              sessionId: providerSessionId,
              leafUuid,
              resumed: true,
              fence: currentFence,
              observedAt: NOW + 1
            }),
            now: NOW + 1
          }
        })
      },
      persistResumePoint: async ({ sessionId, providerSessionId, leafUuid, fence }) => {
        await store.updateRecord(sessionId, {
          kind: 'resume-point',
          args: { fence, handle: claudeProviderHandle(providerSessionId, leafUuid), now: NOW + 1 }
        })
      }
    })

    const asyncSink: StructuredAgentSessionEventSink = {
      appendItem: () => {},
      appendTombstone: () => {},
      publish: () => {},
      tryAppendTransition: () => ({ accepted: true }),
      written: () => writtenGate.promise
    }
    const idleSink: StructuredAgentSessionEventSink = {
      appendItem: () => {},
      appendTombstone: () => {},
      publish: () => {},
      tryAppendTransition: () => ({ accepted: true }),
      written: async () => ({ ok: true })
    }

    const asyncAcq = await adapter.acquire({
      identity: {
        sessionId: 'claude-async',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: claudeProviderHandle('claude-provider-async', null)
      },
      fence: asyncFence,
      spawnToken: 'spawn-async',
      events: asyncSink
    })
    await adapter.open({
      sessionId: 'claude-async',
      fence: asyncFence,
      acquisitionGeneration: asyncAcq.acquisitionGeneration,
      signal: new AbortController().signal
    })

    const idleAcq = await adapter.acquire({
      identity: {
        sessionId: 'claude-idle',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: claudeProviderHandle('claude-provider-idle', 'leaf-idle')
      },
      fence: idleFence,
      spawnToken: 'spawn-idle',
      events: idleSink
    })
    await adapter.open({
      sessionId: 'claude-idle',
      fence: idleFence,
      acquisitionGeneration: idleAcq.acquisitionGeneration,
      signal: new AbortController().signal
    })

    // Trigger a completed turn whose durable journal ack resolves only during close.
    const asyncConn = connections.get('claude-async')!
    asyncConn.emitMessage({
      type: 'assistant',
      uuid: 'leaf-1',
      session_id: 'claude-provider-async',
      message: { id: 'msg-1', role: 'assistant', content: [{ type: 'text', text: 'done' }] }
    })
    asyncConn.emitMessage({
      type: 'result',
      subtype: 'success',
      uuid: 'leaf-1',
      session_id: 'claude-provider-async',
      is_error: false,
      result: 'done'
    })

    const installed = makeInstalledRuntime({
      journalDatabase,
      store,
      adapter,
      logger: logging.logger
    })
    await tearDownRuntime(installed, 'quit')
    openDatabases.delete(journalDatabase)

    expect(logging.scopes()).not.toContain('claude-close-resume-point')
    expect(logging.entries).toEqual([])
    expect(persistCalls).toEqual(['claude-async'])

    const reopened = await openRealStore(root, 'observe')
    const head = agentSessionProviderHandleChainHead(
      reopened.store.getRecord('claude-async')!.providerHandleChain
    )
    expect(head && claudeProviderHandleLeafUuid(head.handle)).toBe('leaf-1')
  })

  it('bounds a wedged persistHandle write, logs one warning, clears its timer, and still closes the journal', async () => {
    const { journalDatabase, store } = await openRealStore(root)
    const logging = recordingStructuredAgentSessionLogger()
    const fence = await seedLiveChat(
      store,
      'claude-wedged',
      'claude',
      claudeProviderHandle('claude-provider-wedged', null)
    )
    const persistStarted = Promise.withResolvers<void>()
    const deadlineMs = 37
    const deadlineHandles: ReturnType<typeof setTimeout>[] = []
    const realSetTimeout = globalThis.setTimeout
    const captureSetTimeout = (targetMs: number, into: ReturnType<typeof setTimeout>[]) =>
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wrapper forwards all arguments to real setTimeout and returns its exact handle.
        ((callback: (...args: unknown[]) => void, ms?: number, ...args: unknown[]) => {
          const handle = realSetTimeout(callback, ms, ...args)
          if (ms === targetMs) {
            into.push(handle)
          }
          return handle
        }) as typeof setTimeout
      )
    captureSetTimeout(deadlineMs, deadlineHandles)
    const clearTimeoutSpy = vi.spyOn(globalThis, 'clearTimeout')

    const adapter = new ClaudeStructuredSessionAdapter({
      resolveLaunch: async () => makeFakeClaudeLaunch('claude-provider-wedged', null),
      openConnection: async (_launch, handlers) =>
        makeFakeClaudeConnection({ pid: 9100, onMessage: handlers?.onMessage }),
      readProcessStartTime: async () => NOW,
      logger: logging.logger,
      persistHandle: () => {
        persistStarted.resolve()
        return new Promise<void>(() => {})
      }
    })

    await adapter.acquire({
      identity: {
        sessionId: 'claude-wedged',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      },
      fence,
      spawnToken: 'spawn-wedged'
    })

    const installed = makeInstalledRuntime({
      journalDatabase,
      store,
      adapter,
      logger: logging.logger
    })
    await tearDownRuntime(installed, 'quit', { pendingWritesTimeoutMs: deadlineMs })
    openDatabases.delete(journalDatabase)

    await persistStarted.promise
    const drainWarnings = logging.entries.filter(
      (entry) => entry.fields.scope === 'runtime-teardown-drain'
    )
    expect(drainWarnings).toHaveLength(1)
    expect(deadlineHandles).toHaveLength(1)
    expect(clearTimeoutSpy).toHaveBeenCalledWith(deadlineHandles[0])
    await expect(journalDatabase.loadRecords()).rejects.toThrow(/closed/i)

    // Fast-completion path also clears its exact deadline timer handle without logging a timeout.
    const fast = await openRealStore(await mkdtemp(join(root, 'fast-')))
    const fastLogging = recordingStructuredAgentSessionLogger()
    const fastDeadlineMs = 4_321
    const fastHandles: ReturnType<typeof setTimeout>[] = []
    captureSetTimeout(fastDeadlineMs, fastHandles)
    await tearDownRuntime(
      makeInstalledRuntime({
        journalDatabase: fast.journalDatabase,
        store: fast.store,
        adapter: { closeAll: async () => {}, drainPendingWrites: async () => {} },
        logger: fastLogging.logger
      }),
      'quit',
      { pendingWritesTimeoutMs: fastDeadlineMs }
    )
    openDatabases.delete(fast.journalDatabase)
    expect(fastHandles).toHaveLength(1)
    expect(clearTimeoutSpy).toHaveBeenCalledWith(fastHandles[0])
    expect(fastLogging.entries).toEqual([])
  })

  it('drains an in-flight Pi history capture write before closing the journal database', async () => {
    const { journalDatabase, store } = await openRealStore(root)
    const logging = recordingStructuredAgentSessionLogger()
    const { resolvePiLaunch, openPiConnection, readProcessStartTime } = scriptedPiChildDeps()

    const persistEntered = Promise.withResolvers<void>()
    const persistRelease = Promise.withResolvers<void>()
    let turnDispatched = false
    const adapter = new PiRpcSessionAdapter({
      resolveLaunch: resolvePiLaunch,
      openConnection: (launch, handlers) => {
        const connection = openPiConnection(launch, handlers)
        const originalRequest = connection.request.bind(connection)
        connection.request = async (command, params, options) => {
          if (command === 'get_entries') {
            return turnDispatched
              ? {
                  entries: [{ id: 'pi-leaf-1', parentId: null, type: 'message' }],
                  leafId: 'pi-leaf-1'
                }
              : { entries: [], leafId: null }
          }
          return originalRequest(command, params, options)
        }
        const originalClose = connection.close.bind(connection)
        connection.close = async () => {
          const result = await originalClose()
          setTimeout(() => persistRelease.resolve(), 15)
          return result
        }
        return connection
      },
      readProcessStartTime,
      logger: logging.logger,
      onLifecycle: () => {},
      onSettled: () => {},
      persistResumePoint: async ({ sessionId, fence, handle }) => {
        persistEntered.resolve()
        await persistRelease.promise
        await store.updateRecord(sessionId, {
          kind: 'resume-point',
          args: { fence, handle, now: NOW + 1 }
        })
      }
    })

    const sink = makePiJournalSink(async () => ({ epoch: 'epoch-1', sequence: 0 }))
    const opened = await openScriptedPiSession(adapter, 'pi-capture-1', sink)
    expect(await seedLiveChat(store, 'pi-capture-1', 'pi', opened.link!.handle)).toBe(1)

    // Complete one Pi turn so PiHistoryCapture starts its durable resume-point write.
    turnDispatched = true
    const outcome = await adapter.dispatch({
      sessionId: 'pi-capture-1',
      fence: 1,
      clientMessageId: 'msg-pi-1',
      body: { kind: 'message', role: 'user', blocks: [{ type: 'text', text: 'hello pi' }] }
    })
    expect(outcome.state).not.toBe('rejected')
    await persistEntered.promise

    const installed = makeInstalledRuntime({
      journalDatabase,
      store,
      adapter: {
        closeAll: async () => {
          await adapter.closeAll()
          adapter.acknowledgeSessionRelease('pi-capture-1')
        },
        drainPendingWrites: () => adapter.drainPendingWrites()
      },
      waitForRecovery: () => adapter.drainObservedExits(),
      logger: logging.logger
    })
    await tearDownRuntime(installed, 'quit')
    openDatabases.delete(journalDatabase)

    expect(logging.entries).toEqual([])
    const reopened = await openRealStore(root, 'observe')
    const head = agentSessionProviderHandleChainHead(
      reopened.store.getRecord('pi-capture-1')!.providerHandleChain
    )
    expect(head?.handle.resumeCursor).toContain('pi-leaf-1')
  })

  it('does not block observed-exit recovery when a retired Pi history capture stalls on journal cursor read', async () => {
    const { journalDatabase, store } = await openRealStore(root)
    const logging = recordingStructuredAgentSessionLogger()
    const { resolvePiLaunch, openPiConnection, readProcessStartTime } = scriptedPiChildDeps()

    const cursorStarted = Promise.withResolvers<void>()
    const cursorGate = Promise.withResolvers<{ epoch: string; sequence: number }>()
    let stallCursor = false
    const adapter = new PiRpcSessionAdapter({
      resolveLaunch: resolvePiLaunch,
      openConnection: (launch, handlers) => {
        const connection = openPiConnection(launch, handlers)
        const originalRequest = connection.request.bind(connection)
        connection.request = async (command, params, options) => {
          if (command === 'get_entries') {
            return { entries: [], leafId: null }
          }
          return originalRequest(command, params, options)
        }
        return connection
      },
      readProcessStartTime,
      logger: logging.logger,
      onLifecycle: () => {},
      onSettled: () => {},
      persistResumePoint: async () => {}
    })

    const sink = makePiJournalSink(async () => {
      if (!stallCursor) {
        return { epoch: 'epoch-1', sequence: 0 }
      }
      cursorStarted.resolve()
      return cursorGate.promise
    })

    await openScriptedPiSession(adapter, 'pi-stalled-1', sink)
    stallCursor = true
    await adapter.dispatch({
      sessionId: 'pi-stalled-1',
      fence: 1,
      clientMessageId: 'msg-pi-stalled-1',
      body: {
        kind: 'message',
        role: 'user',
        blocks: [{ type: 'text', text: 'stall capture cursor' }]
      }
    })
    await cursorStarted.promise

    // Close and retire the Pi session while its history capture is stalled awaiting cursor().
    await adapter.closeSession('pi-stalled-1')
    adapter.acknowledgeSessionRelease('pi-stalled-1')

    let recoveryResolved = false
    const installed = makeInstalledRuntime({
      journalDatabase,
      store,
      adapter,
      waitForRecovery: async () => {
        await adapter.drainObservedExits()
        recoveryResolved = true
      },
      logger: logging.logger
    })
    await tearDownRuntime(installed, 'quit', { pendingWritesTimeoutMs: 40 })
    openDatabases.delete(journalDatabase)

    expect(recoveryResolved).toBe(true)
    const timeoutLogs = logging.entries.filter(
      (entry) =>
        entry.fields.scope === 'runtime-teardown-drain' &&
        entry.message.includes('did not finish before shutdown deadline')
    )
    expect(timeoutLogs).toHaveLength(1)

    // Once the closed reader rejects the pending cursor read, retiringHistory clears cleanly.
    cursorGate.reject(new Error('journal reader closed'))
    await adapter.drainPendingWrites()
  })

  it('persists a Claude handle when closed after open() before recordStartedHandle commits, and skips once committed', async () => {
    const { journalDatabase, store } = await openRealStore(root)
    const logging = recordingStructuredAgentSessionLogger()
    const uncommittedFence = await seedLiveChat(
      store,
      'claude-pre-commit',
      'claude',
      claudeProviderHandle('claude-provider-p1', 'leaf-1')
    )
    const committedFence = await seedLiveChat(store, 'claude-committed', 'claude', null)
    let nextPid = 9300
    const adapter = createStructuredClaudeRuntimeAdapter({
      store,
      resolveWorkspacePath: async () => root,
      resolveLaunch: async ({ identity }) =>
        identity.sessionId === 'claude-pre-commit'
          ? makeFakeClaudeLaunch('claude-provider-p1', 'leaf-2')
          : makeFakeClaudeLaunch('claude-provider-committed', null),
      openClaudeConnection: async (_launch, handlers) =>
        makeFakeClaudeConnection({ pid: nextPid++, onMessage: handlers?.onMessage }),
      readProcessStartTime: async () => NOW,
      onLifecycleEvent: () => {},
      logger: logging.logger
    })

    const preCommitAcq = await adapter.acquire({
      identity: {
        sessionId: 'claude-pre-commit',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: claudeProviderHandle('claude-provider-p1', 'leaf-1')
      },
      fence: uncommittedFence,
      spawnToken: 'spawn-p1'
    })
    // open() completes, but host recordStartedHandle has NOT committed 'leaf-2' to store yet.
    await adapter.open({
      sessionId: 'claude-pre-commit',
      fence: uncommittedFence,
      acquisitionGeneration: preCommitAcq.acquisitionGeneration,
      signal: new AbortController().signal
    })

    const committedAcq = await adapter.acquire({
      identity: {
        sessionId: 'claude-committed',
        workspaceId: 'workspace-1',
        hostId: 'local',
        agent: 'claude',
        providerHandle: null
      },
      fence: committedFence,
      spawnToken: 'spawn-committed'
    })
    const openedCommitted = await adapter.open({
      sessionId: 'claude-committed',
      fence: committedFence,
      acquisitionGeneration: committedAcq.acquisitionGeneration,
      signal: new AbortController().signal
    })
    await store.updateRecord('claude-committed', {
      kind: 'provider-handle',
      args: { fence: committedFence, link: openedCommitted.link!, now: NOW + 1 }
    })

    const updateSpy = vi.spyOn(store, 'updateRecord')
    await tearDownRuntime(
      makeInstalledRuntime({ journalDatabase, store, adapter, logger: logging.logger }),
      'quit'
    )
    openDatabases.delete(journalDatabase)

    expect(logging.entries).toEqual([])
    expect(updateSpy.mock.calls.map(([id]) => id)).toEqual(['claude-pre-commit'])
    const reopened = await openRealStore(root, 'observe')
    const head = agentSessionProviderHandleChainHead(
      reopened.store.getRecord('claude-pre-commit')!.providerHandleChain
    )
    expect(head && claudeProviderHandleLeafUuid(head.handle)).toBe('leaf-2')
  })

  it('drains ACP resumeCursorWrite after unexpected exit and isolates rejecting adapters via Promise.allSettled', async () => {
    const { journalDatabase, store } = await openRealStore(root)
    const logging = recordingStructuredAgentSessionLogger()
    const fence = await seedLiveChat(store, 'acp-exit-1', 'claude', claudeProviderHandle('p', null))
    const persistGate = Promise.withResolvers<void>()
    let acpPersisted = false
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: AcpStructuredChildren only reads deps.spec.agent and deps.logger on finish().
    const children = new AcpStructuredChildren({
      spec: { agent: 'opencode' },
      logger: logging.logger
    } as unknown as ConstructorParameters<typeof AcpStructuredChildren>[0])
    const child = {
      sessionId: 'acp-exit-1',
      fence,
      acquisitionGeneration: 'gen-1',
      spec: {
        agent: 'opencode',
        conversationBackend: {
          withModel: (_cur: string | undefined, model: string) => `m:${model}`
        }
      },
      lane: { translator: { providerSessionId: 'acp-native-1' } },
      options: { concreteModelId: () => 'model-a' },
      ended: false,
      closeRequested: false,
      connection: { exited: true, stderrTail: () => '' },
      dispose: () => {},
      resumeCursor: undefined,
      persistedResumeCursor: undefined,
      resumeCursorWriteRevision: 0,
      resumeCursorWrite: undefined
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test exercises AcpStructuredChildren.finish() and drainPendingWrites() on a minimal child fake.
    children.sessions.set('acp-exit-1', child as unknown as AcpStructuredChild)
    syncAcpResumeCursor(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: syncAcpResumeCursor reads only these fields.
      child as unknown as Parameters<typeof syncAcpResumeCursor>[0],
      {
        logger: logging.logger,
        persistResumePoint: async () => {
          await persistGate.promise
          acpPersisted = true
        }
      }
    )
    // Unexpected exit removes the session from children.sessions before tearDownRuntime starts.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: same minimal child fake.
    children.finish(child as unknown as AcpStructuredChild, NOW)
    expect(children.sessions.size).toBe(0)

    const failingAdapter = {
      drainPendingWrites: async () => {
        throw new Error('sibling drain boom')
      }
    }
    const teardown = tearDownRuntime(
      makeInstalledRuntime({
        journalDatabase,
        store,
        adapter: {
          closeAll: async () => {},
          drainPendingWrites: () => children.drainPendingWrites()
        },
        extraAdapters: [failingAdapter],
        logger: logging.logger
      }),
      'quit'
    )
    setTimeout(() => persistGate.resolve(), 15)
    await teardown
    openDatabases.delete(journalDatabase)

    expect(acpPersisted).toBe(true)
    expect(logging.entries.filter((e) => e.fields.scope === 'runtime-teardown-drain')).toHaveLength(
      1
    )
  })
})
