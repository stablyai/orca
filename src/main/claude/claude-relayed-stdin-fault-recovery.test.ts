import { afterEach, describe, expect, it, vi } from 'vitest'
import type * as ClaudeAgentSdk from '@anthropic-ai/claude-agent-sdk'
import type { DaemonClient } from '../daemon/transport/client/daemon-client'
import type {
  ProviderRelayAttachResult,
  ProviderRelayExit,
  ProviderRelayInfo
} from '../daemon/protocol/daemon-provider-relay-protocol'
import { setAppEnvironment } from '../../shared/app-lifecycle/app-environment'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import {
  installProviderRelayRoute,
  providerRelayRunLiveness
} from '../provider-relay/app-provider-relays'
import { installProviderRelayRecords } from '../provider-relay/provider-relay-placed-records'
import type { AgentSessionRecord } from '../../shared/agent-session/lifecycle/agent-session-record'
import type { AgentJournalMessageItem } from '../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionEventSink } from '../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionLogger } from '../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { StructuredAgentSessionInputNotAdmitted } from '../native-chat/agent-session-wire/delivery/structured-agent-session-input-admission'
import {
  openClaudeStreamJsonConnection,
  type ClaudeStreamJsonConnection,
  type ClaudeStreamJsonConnectionHandlers
} from './claude-stream-json-connection'
import { openKeptClaudeAgentConnection } from './relay/claude-kept-agent-connection'
import { ClaudeStructuredSessionAdapter } from './structured/claude-structured-session-adapter'
import { CLAUDE_STRUCTURED_BASE_OPTIONS } from './structured/launch/claude-structured-launch-resolution'

const SESSION = '00000000-0000-4000-8000-00000000f001'
const ROOT = { session_id: SESSION, parent_tool_use_id: null }
const USER_BODY: AgentJournalMessageItem = {
  kind: 'message',
  role: 'user',
  blocks: [{ type: 'text', text: 'hello after stall' }]
}

const EMPTY_ATTACH: ProviderRelayAttachResult = {
  replayThroughSeq: 0,
  pending: [],
  maxClientRequestId: null,
  initializeResultSent: false,
  stderrTail: '',
  exit: null
}

function createFakeRelayDaemon(options: {
  relayId?: string
  pid?: number
  onWrite: (data: string) => Promise<unknown>
  onClose: (emitExit: (exit: ProviderRelayExit) => void) => Promise<unknown>
  listRelays?: () => ProviderRelayInfo[]
}) {
  const relayId = options.relayId ?? 'relay-claude-1'
  const pid = options.pid ?? 42420
  const eventListeners = new Set<(event: unknown) => void>()
  const closeListeners = new Set<(explicit: boolean) => void>()
  const calls: { method: string; params?: unknown }[] = []

  const emitExit = (exit: ProviderRelayExit): void => {
    for (const listener of eventListeners) {
      listener({ type: 'event', event: 'relayExit', sessionId: relayId, payload: exit })
    }
  }

  const client = {
    ensureConnected: async () => {},
    ensureConnectedWithin: async () => {},
    getDaemonIdentity: () => ({
      pid: 999,
      startedAtMs: 1,
      launchNonce: 'test-daemon-nonce',
      protocolVersion: 999,
      appVersion: '1.4.308',
      providerRelay: true,
      providerRelayKeep: true
    }),
    connectedListeners: {
      add: () => () => {}
    },
    onEvent: (listener: (event: unknown) => void) => {
      eventListeners.add(listener)
      return () => {
        eventListeners.delete(listener)
      }
    },
    onConnectionClosed: (listener: (explicit: boolean) => void) => {
      closeListeners.add(listener)
      return () => {
        closeListeners.delete(listener)
      }
    },
    request: async (method: string, params?: Record<string, unknown>) => {
      calls.push({ method, params })
      if (method === 'relaySpawn') {
        return { relayId, pid, attach: EMPTY_ATTACH }
      }
      if (method === 'relayAttach') {
        return EMPTY_ATTACH
      }
      if (method === 'relayList') {
        return {
          daemonInstance: 'test-daemon-nonce',
          relays: options.listRelays ? options.listRelays() : []
        }
      }
      if (method === 'relayWrite') {
        return options.onWrite(String(params?.data ?? ''))
      }
      if (method === 'relayClose') {
        return options.onClose(emitExit)
      }
      if (method === 'relayAck' || method === 'relayDetach') {
        return {}
      }
      throw new Error(`unexpected daemon request: ${method}`)
    }
  }

  return {
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: relay tests supply only the DaemonClient methods invoked by ProviderRelayChannel
    client: client as unknown as DaemonClient,
    calls,
    emitExit
  }
}

/** Minimal SDK query double that drives the spawned child's stdin and stays alive until stdout ends. */
function createFakeSdkQuery(): typeof ClaudeAgentSdk.query {
  const impl = ({ prompt, options }: Parameters<typeof ClaudeAgentSdk.query>[0]) => {
    const childEnv: Record<string, string | undefined> = {}
    if (options?.env) {
      for (const [key, value] of Object.entries(options.env)) {
        childEnv[key] = value
      }
    }
    const child = options?.spawnClaudeCodeProcess?.({
      command: options.pathToClaudeCodeExecutable ?? 'claude',
      args: ['--output-format', 'stream-json', '--input-format', 'stream-json'],
      cwd: options.cwd,
      env: childEnv,
      signal: new AbortController().signal
    })
    if (!child) {
      throw new Error('fake SDK query expected spawnClaudeCodeProcess')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderChild stdin/stdout are Node streams in the relay test harness
    const stdin = child.stdin as unknown as NodeJS.WritableStream
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: ProviderChild stdin/stdout are Node streams in the relay test harness
    const stdout = child.stdout as unknown as NodeJS.ReadableStream
    stdin.on('error', () => {
      // Mirrors the SDK's input pump tolerating a stdin failure while stdout stays open.
    })
    void (async () => {
      if (typeof prompt === 'string') {
        return
      }
      try {
        for await (const message of prompt) {
          await new Promise<void>((resolve, reject) => {
            stdin.write(`${JSON.stringify(message)}\n`, (error) => {
              if (error) {
                reject(error)
              } else {
                resolve()
              }
            })
          })
        }
      } catch {
        // Input pump stops on stdin error while the live child keeps stdout open.
      }
    })()

    const stdoutEnded = new Promise<void>((resolve) => {
      stdout.once('end', resolve)
      stdout.once('close', resolve)
    })
    stdout.resume()

    const stream = {
      [Symbol.asyncIterator]: () => ({
        next: async () => {
          await stdoutEnded
          return { done: true as const, value: undefined }
        },
        return: async () => ({ done: true as const, value: undefined })
      })
    }

    const queryResult = {
      ...stream,
      interrupt: async () => {},
      setPermissionMode: async () => {},
      setModel: async () => {},
      applyFlagSettings: async () => {},
      supportedCommands: async () => [],
      supportedModels: async () => [],
      mcpServerStatus: async () => [],
      initializationResult: async () => ({
        commands: [],
        output_style: 'default',
        available_output_styles: ['default'],
        models: [],
        account: {}
      }),
      stopTask: async () => {},
      backgroundTask: async () => false,
      getSettings: async () => ({}),
      getContextUsage: async () => ({}),
      renameSession: async () => {}
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double supplies only the SDK Query members invoked by openClaudeStreamJsonConnection
    return queryResult as unknown as ReturnType<typeof ClaudeAgentSdk.query>
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: queryImpl test double accepts the options shape passed by openClaudeStreamJsonConnection
  return impl as unknown as typeof ClaudeAgentSdk.query
}

function createMockLogger() {
  const warnings: { message: string; fields: Record<string, unknown> }[] = []
  const logger: StructuredAgentSessionLogger = {
    warn: (message, fields) => {
      warnings.push({ message, fields })
    },
    error: () => {}
  }
  return { logger, warnings }
}

afterEach(() => {
  installProviderRelayRoute(null)
  installProviderRelayRecords(null)
  vi.restoreAllMocks()
})

describe('Claude relayed stdin fault recovery', () => {
  it('closes a daemon-relayed Claude agent on stdin write failure and emits unexpected exit with the underlying cause', async () => {
    setAppEnvironment({
      getPath: () => '/tmp',
      getAppPath: () => process.cwd(),
      getVersion: () => '1.4.308',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    const writeTimeout = new Error('Request timed out: relayWrite')
    const daemon = createFakeRelayDaemon({
      onWrite: async () => {
        throw writeTimeout
      },
      onClose: async (emitExit) => {
        setTimeout(() => emitExit({ code: null, signal: 'SIGTERM' }), 10)
        return { closed: true }
      }
    })
    installProviderRelayRoute({
      current: async () => daemon.client,
      all: async () => [daemon.client],
      appVersion: '1.4.308',
      idleStopMs: () => null
    })

    const faults: Error[] = []
    const exits: { error: Error; expected: boolean | undefined }[] = []
    const connection = await openClaudeStreamJsonConnection(
      {
        pathToClaudeCodeExecutable: '/usr/local/bin/claude',
        options: {},
        cwd: '/tmp/claude-relay-fault',
        relayChatKey: SESSION
      },
      {
        onFault: (error) => faults.push(error),
        onExit: (error, exit) => exits.push({ error, expected: exit?.expected })
      },
      undefined,
      createFakeSdkQuery()
    )

    await expect(
      connection.send({ type: 'user', message: { role: 'user', content: [] } })
    ).rejects.toThrow()

    const exitError = await connection.exited
    expect(daemon.calls.some((call) => call.method === 'relayClose')).toBe(true)
    expect(connection.faulted).toBe(true)
    expect(connection.closed).toBe(true)
    expect(exits).toHaveLength(1)
    expect(exits[0]?.expected).toBe(false)
    expect(exitError?.cause).toBe(writeTimeout)
    expect(faults).toHaveLength(1)
  })

  it('logs live-root faults and write refusals to the trace logger, and replaces a faulted live agent once close succeeds', async () => {
    let handlers: ClaudeStreamJsonConnectionHandlers = {}
    let allowClose = false
    let closed = false
    let faulted = false
    let rootVerdict: 'live' | 'exited' = 'live'
    let exitFired = false
    const closeSpy = vi.fn(async () => {
      if (!allowClose) {
        return false
      }
      closed = true
      rootVerdict = 'exited'
      if (!exitFired) {
        exitFired = true
        handlers.onExit?.(new Error('claude stream-json exited'), { expected: true })
      }
      return true
    })

    const { logger, warnings } = createMockLogger()
    const appended: { id: string; text: string }[] = []
    const sink: StructuredAgentSessionEventSink = {
      appendItem: (identity, body) => {
        if (body.kind === 'status') {
          const id = 'clientMessageId' in identity ? identity.clientMessageId : ''
          appended.push({ id, text: body.text })
        }
      },
      appendTombstone: () => {},
      publish: () => {}
    }

    const adapter = new ClaudeStructuredSessionAdapter({
      logger,
      resolveLaunch: async () => ({
        pathToClaudeCodeExecutable: '/usr/local/bin/claude',
        options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: SESSION },
        cwd: '/tmp/claude-fault-recovery',
        claudeConfigDir: '/tmp/claude-fault-recovery-config',
        providerSessionId: SESSION,
        resumeLeafUuid: null,
        resumesTranscript: false,
        cliFlag: async () => 'supported',
        continuesChain: false
      }),
      openConnection: async (_launch, connectionHandlers) => {
        handlers = connectionHandlers ?? {}
        const connection: ClaudeStreamJsonConnection = {
          pid: 5511,
          spawned: Promise.resolve(),
          get closed() {
            return closed
          },
          get faulted() {
            return faulted
          },
          get exitVerdict() {
            return { root: rootVerdict, tree: rootVerdict }
          },
          send: async (_message, beforeDispatch) => {
            if (closed) {
              const { claudeUnwrittenUserMessageError } =
                await import('./sdk-transport/claude-agent-sdk-user-message-queue')
              throw claudeUnwrittenUserMessageError(new Error('Request timed out: relayWrite'))
            }
            if (beforeDispatch) {
              await beforeDispatch()
            }
          },
          close: closeSpy,
          interrupt: async () => undefined,
          cancelAsyncMessage: async () => false,
          setModel: async () => {},
          setPermissionMode: async () => {},
          applyFlagSettings: async () => {},
          stopTask: async () => {},
          backgroundTask: async () => false,
          supportedModels: async () => [],
          mcpServerStatus: async () => [],
          initializationResult: async () => ({
            commands: [],
            output_style: 'default',
            available_output_styles: ['default'],
            models: [],
            account: {}
          }),
          getSettings: async () => ({}),
          getContextUsage: async () => ({
            categories: [],
            totalTokens: 0,
            maxTokens: 200_000,
            rawMaxTokens: 200_000,
            percentage: 0,
            model: 'claude-sonnet-4-6',
            isAutoCompactEnabled: true,
            memoryFiles: [],
            mcpTools: [],
            agents: []
          }),
          renameSession: async () => {}
        }
        return connection
      }
    })

    await adapter.acquire({
      identity: {
        sessionId: SESSION,
        workspaceId: 'ws-1',
        hostId: LOCAL_EXECUTION_HOST_ID,
        agent: 'claude',
        providerHandle: null
      },
      fence: 1,
      spawnToken: 'spawn-1',
      events: sink
    })
    handlers.onMessage?.({ ...ROOT, type: 'system', subtype: 'init', model: 'claude-sonnet-4-6' })

    // Simulate a live-root transport fault whose initial close timed out during a daemon stall.
    faulted = true
    closed = true
    const liveFault = new Error('claude stream-json exited', {
      cause: new Error('Request timed out: relayWrite')
    })
    handlers.onFault?.(liveFault)
    expect(warnings.some((entry) => entry.fields.scope === 'claude-connection-fault')).toBe(true)

    // While the daemon is still unreachable, close fails: refuse without splitting the chat, and trace the refusal.
    const refused = await adapter.dispatch({
      sessionId: SESSION,
      fence: 1,
      clientMessageId: 'msg-while-stalled',
      body: USER_BODY
    })
    expect(refused).toMatchObject({
      state: 'rejected',
      reason: 'provider_write_failed',
      rejection: { kind: 'writeFailed' }
    })
    expect(closeSpy).toHaveBeenCalledTimes(1)
    const loggedRefusal = warnings.find(
      (entry) => entry.fields.scope === 'claude-dispatch-write-failed'
    )
    expect(loggedRefusal).toBeDefined()
    expect(loggedRefusal?.fields.sessionId).toBe(SESSION)
    expect(loggedRefusal?.fields.clientMessageId).toBe('msg-while-stalled')
    expect(loggedRefusal?.fields.error).toBeInstanceOf(Error)

    // Compact on a faulted live connection retires it when close succeeds, and rejects cleanly instead of throwing.
    allowClose = true
    const compactRefused = await adapter.compact({
      sessionId: SESSION,
      fence: 1,
      command: {
        clientMessageId: 'cmd-after-stall',
        turnId: 'turn-compact-1',
        identity: { provider: 'orca', clientMessageId: 'cmd-after-stall' },
        resultIdentity: { provider: 'orca', clientMessageId: 'cmd-after-stall:result' },
        running: { kind: 'turn', turnId: 'turn-compact-1', state: 'running', requestedAt: 100 }
      }
    })
    expect(compactRefused).toMatchObject({
      state: 'rejected',
      reason: 'provider_write_failed',
      rejection: { kind: 'writeFailed' }
    })
    expect(closeSpy).toHaveBeenCalledTimes(3)
    expect(appended).toHaveLength(0)

    // Restore faulted live state on a fresh session to verify normal message dispatch triggers host replacement once close succeeds.
    closed = false
    faulted = false
    rootVerdict = 'live'
    exitFired = false
    await adapter.acquire({
      identity: {
        sessionId: `${SESSION}-2`,
        workspaceId: 'ws-1',
        hostId: LOCAL_EXECUTION_HOST_ID,
        agent: 'claude',
        providerHandle: null
      },
      fence: 2,
      spawnToken: 'spawn-2',
      events: sink
    })
    handlers.onMessage?.({ ...ROOT, type: 'system', subtype: 'init', model: 'claude-sonnet-4-6' })
    faulted = true
    closed = true
    rootVerdict = 'live'
    exitFired = false
    allowClose = true
    await expect(
      adapter.dispatch({
        sessionId: `${SESSION}-2`,
        fence: 2,
        clientMessageId: 'msg-after-stall',
        body: USER_BODY
      })
    ).rejects.toSatisfy(
      (error: unknown) =>
        error instanceof StructuredAgentSessionInputNotAdmitted && error.reason === 'replaced'
    )
    expect(closeSpy).toHaveBeenCalledTimes(5)
    expect(appended).toHaveLength(1)
    expect(appended[0]?.text).toContain('restarted this chat')
  })

  it('settles an explicit close after a failed kept-agent inputBroke close as expected so replacement can proceed', async () => {
    const writeTimeout = new Error('Request timed out: relayWrite')
    let allowClose = false
    const daemon = createFakeRelayDaemon({
      relayId: 'relay-kept-1',
      listRelays: () => [
        {
          relayId: 'relay-kept-1',
          chatKey: SESSION,
          agent: 'claude-code',
          pid: 42420,
          spawnedAtMs: 1,
          attached: false,
          exit: null,
          nextSeq: 1,
          ackedSeq: 0,
          pendingCount: 0
        }
      ],
      onWrite: async () => {
        throw writeTimeout
      },
      onClose: async (emitExit) => {
        if (!allowClose) {
          throw new Error('Request timed out: relayClose')
        }
        setTimeout(() => emitExit({ code: null, signal: 'SIGTERM' }), 10)
        return { closed: true }
      }
    })
    installProviderRelayRoute({
      current: async () => daemon.client,
      all: async () => [daemon.client],
      appVersion: '1.4.308',
      idleStopMs: () => null
    })
    const recordShape = {
      sessionId: SESSION,
      provider: 'claude',
      location: { executionHostId: LOCAL_EXECUTION_HOST_ID },
      lastRunPlacement: {
        fence: 1,
        kind: 'relayed',
        relayId: 'relay-kept-1',
        daemon: { instance: 'test-daemon-nonce', pid: 999, startedAtMs: 1 },
        agent: {
          hostId: LOCAL_EXECUTION_HOST_ID,
          pid: 42420,
          processStartTimeMs: null,
          spawnToken: 'kept-agent-token'
        }
      },
      lease: {
        runtimeFence: 1,
        ownerProcess: {
          hostId: LOCAL_EXECUTION_HOST_ID,
          pid: 42420,
          processStartTimeMs: null,
          spawnToken: 'kept-agent-token'
        }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: providerRelayRunLiveness reads only sessionId, provider, location, lastRunPlacement, and lease
    const record = recordShape as unknown as AgentSessionRecord
    installProviderRelayRecords({
      get: (id) => (id === SESSION ? record : null),
      list: () => [record]
    })
    expect(await providerRelayRunLiveness(record, { fresh: true })).toBe('kept')

    const exits: { error: Error; expected: boolean | undefined }[] = []
    const connection = await openKeptClaudeAgentConnection(
      SESSION,
      {
        pathToClaudeCodeExecutable: '/usr/local/bin/claude',
        options: {},
        cwd: '/tmp/claude-kept-fault'
      },
      {
        onExit: (error, exit) => exits.push({ error, expected: exit?.expected })
      }
    )
    expect(connection).not.toBeNull()
    connection!.kept.releaseOutput()

    // Trigger stdin error while relayClose is failing; advance past the failed close wait, then explicitly close once daemon recovers.
    vi.useFakeTimers()
    try {
      await expect(
        connection!.send({ type: 'user', message: { role: 'user', content: [] } })
      ).rejects.toThrow()
      // Let inputBroke's background close attempt time out (RELAY_CLOSE_WAIT_MS = 15s) and clear closePromise.
      await vi.advanceTimersByTimeAsync(16_000)

      allowClose = true
      const closing = connection!.close()
      await vi.advanceTimersByTimeAsync(50)
      expect(await closing).toBe(true)
      const exitError = await connection!.exited
      expect(exits).toHaveLength(1)
      expect(exits[0]?.expected).toBe(true)
      expect(exitError?.cause).toBe(writeTimeout)
    } finally {
      vi.useRealTimers()
    }
  })

  it('recovers a real relayed Claude connection whose initial fault-close timed out during a stall without affecting intentional close', async () => {
    setAppEnvironment({
      getPath: () => '/tmp',
      getAppPath: () => process.cwd(),
      getVersion: () => '1.4.308',
      isPackaged: () => false,
      onWillQuit: () => {},
      exit: () => {},
      getAppMetrics: () => []
    })
    const writeTimeout = new Error('Request timed out: relayWrite')
    let allowClose = false
    const daemon = createFakeRelayDaemon({
      relayId: 'relay-claude-stall-2',
      onWrite: async () => {
        throw writeTimeout
      },
      onClose: async (emitExit) => {
        if (!allowClose) {
          throw new Error('Request timed out: relayClose')
        }
        setTimeout(() => emitExit({ code: null, signal: 'SIGTERM' }), 10)
        return { closed: true }
      }
    })
    installProviderRelayRoute({
      current: async () => daemon.client,
      all: async () => [daemon.client],
      appVersion: '1.4.308',
      idleStopMs: () => null
    })

    const { logger, warnings } = createMockLogger()
    const appended: string[] = []
    const sink: StructuredAgentSessionEventSink = {
      appendItem: (_identity, body) => {
        if (body.kind === 'status') {
          appended.push(body.text)
        }
      },
      appendTombstone: () => {},
      publish: () => {}
    }
    const queryImpl = createFakeSdkQuery()
    const adapter = new ClaudeStructuredSessionAdapter({
      logger,
      resolveLaunch: async () => ({
        pathToClaudeCodeExecutable: '/usr/local/bin/claude',
        options: { ...CLAUDE_STRUCTURED_BASE_OPTIONS, sessionId: `${SESSION}-stall` },
        cwd: '/tmp/claude-relay-stall',
        claudeConfigDir: '/tmp/claude-relay-stall-config',
        providerSessionId: `${SESSION}-stall`,
        resumeLeafUuid: null,
        resumesTranscript: false,
        cliFlag: async () => 'supported',
        continuesChain: false
      }),
      openConnection: (launch, connectionHandlers) =>
        openClaudeStreamJsonConnection(launch, connectionHandlers, undefined, queryImpl)
    })

    vi.useFakeTimers()
    try {
      await adapter.acquire({
        identity: {
          sessionId: `${SESSION}-stall`,
          workspaceId: 'ws-1',
          hostId: LOCAL_EXECUTION_HOST_ID,
          agent: 'claude',
          providerHandle: null
        },
        fence: 1,
        spawnToken: 'spawn-stall',
        events: sink
      })

      // First send hits relayWrite timeout while relayClose also fails during the daemon stall.
      const firstOutcome = adapter.dispatch({
        sessionId: `${SESSION}-stall`,
        fence: 1,
        clientMessageId: 'msg-stall-1',
        body: USER_BODY
      })
      await vi.advanceTimersByTimeAsync(16_000)
      expect((await firstOutcome).state).toBe('unknown')
      expect(warnings.some((entry) => entry.fields.scope === 'claude-connection-fault')).toBe(true)

      // Daemon recovers: the next send closes the lingering relayed agent and triggers replacement.
      allowClose = true
      const recovery = adapter.dispatch({
        sessionId: `${SESSION}-stall`,
        fence: 1,
        clientMessageId: 'msg-stall-2',
        body: USER_BODY
      })
      // Attach rejection expectation before advancing timers so Node never flags an unhandled rejection.
      const assertion = expect(recovery).rejects.toSatisfy(
        (error: unknown) =>
          error instanceof StructuredAgentSessionInputNotAdmitted && error.reason === 'replaced'
      )
      await vi.advanceTimersByTimeAsync(50)
      await assertion
      expect(
        daemon.calls.filter((call) => call.method === 'relayClose').length
      ).toBeGreaterThanOrEqual(2)
      expect(appended).toHaveLength(1)
    } finally {
      vi.useRealTimers()
    }
  })
})
