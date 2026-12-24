import { afterEach, describe, expect, it, vi } from 'vitest'
import { randomUUID } from 'node:crypto'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  codexServerLaunchedSchema,
  codexServerStartedSchema,
  codexSharedServerProblemSchema
} from '../../../../shared/telemetry/schemas/telemetry-daemon-runtime-event-schemas'
import { AgentSessionPreSpawnError } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-errors'
import {
  clearHostQuitPending,
  markHostQuitPending
} from '../../../startup/quit/host-shutdown-state'
import { providerRelayExit } from '../../../daemon/provider-relay/provider-relay-detached-cap'
import { spawnManagedProviderProcess } from '../../../provider-process/managed-provider-process'
import { awaitProviderChildSpawn } from '../../../provider-process/provider-child'
import { codexConnectionOpener } from '../../structured/acquisition/codex-structured-connection-opener'
import {
  EMPTY_RELAY_ATTACH,
  fakeProviderRelayChannel
} from '../../../provider-relay/fake-provider-relay-channel.test-fixture'
import { installProviderRelayRoute } from '../../../provider-relay/app-provider-relays'
import { relayedManagedProcess } from '../../../provider-relay/relayed-managed-process'
import { RelayedProviderChild } from '../../../provider-relay/relayed-provider-child'
import {
  spawnCodexAppServerConnection,
  spawnRelayedCodexAppServerConnection
} from '../codex-app-server-connection'
import { codexAppServerExitFacts } from '../codex-app-server-exit-error'
import { initializeCodexAppServerConnection } from '../codex-app-server-handshake'
import { trackSeparateCodexServer } from '../codex-separate-server-telemetry'
import {
  dedupeCodexSharedServerProblemTelemetry,
  setCodexServerLaunchTelemetry,
  setCodexServerStartedTelemetry,
  setCodexSharedServerProblemTelemetry,
  type CodexServerMode,
  type CodexSharedServerProblemFacts,
  type CodexSharedServerProblemReason
} from '../codex-server-launch-telemetry'
import { CODEX_SHARED_SERVER_HUNG_MS } from './codex-shared-server-hang-watch'
import { CodexSharedServer } from './codex-shared-server'
import { CodexSharedServerPool } from './codex-shared-server-pool'
import { codexSharedServerProblemFacts } from './codex-shared-server-problem-facts'
import {
  chat,
  fakeCodex,
  launch,
  startThread,
  withKnownVersion
} from './codex-shared-server-pool-fixture'

afterEach(() => {
  vi.useRealTimers()
  clearHostQuitPending()
  installProviderRelayRoute(null)
  setCodexServerLaunchTelemetry(undefined)
  setCodexServerStartedTelemetry(undefined)
  setCodexSharedServerProblemTelemetry(undefined)
})

describe('shared Codex server isolation and telemetry', () => {
  it('never shares a server across different OPENAI_API_KEY values for the same home and binary', async () => {
    const { servers, pool } = fakeCodex()
    const base = launch('/home/a/.codex')
    await pool.open(
      { ...base, env: { ...base.env, OPENAI_API_KEY: 'sk-test-a' } },
      chat().handlers,
      { sessionId: 'api-a', skillRoots: [] }
    )
    await pool.open(
      { ...base, env: { ...base.env, OPENAI_API_KEY: 'sk-test-b' } },
      chat().handlers,
      { sessionId: 'api-b', skillRoots: [] }
    )
    expect(servers).toHaveLength(2)
  })

  it('reports shared server problems without reporting planned stops or cancelled opens', async () => {
    const problems: CodexSharedServerProblemReason[] = []
    const payloads: (CodexSharedServerProblemFacts['props'] & {
      reason: CodexSharedServerProblemReason
    })[] = []
    setCodexServerStartedTelemetry(() => true)
    setCodexSharedServerProblemTelemetry((reason, facts) => {
      problems.push(reason)
      payloads.push({ reason, ...facts.props })
    })

    // 1. Unexpected crash reports crashed; planned idle stop and pre-initialize exit do not.
    const { servers, pool } = fakeCodex()
    const conn = await pool.open(launch(), chat().handlers, { sessionId: 'c1', skillRoots: [] })
    servers[0]!.crash()
    expect(problems).toEqual(['crashed'])
    expect(conn.closed).toBe(true)

    const earlyExitPool = withKnownVersion(
      new CodexSharedServerPool(
        async (_l, h) => {
          h?.onExit?.(new Error('ENOENT'), { expected: false })
          throw new Error('ENOENT')
        },
        undefined,
        () => undefined
      )
    )
    await expect(
      earlyExitPool.open(launch(), chat().handlers, { sessionId: 'c1b', skillRoots: [] })
    ).rejects.toThrow('ENOENT')
    expect(problems).toEqual(['crashed'])

    vi.useFakeTimers()
    const planned = fakeCodex()
    const connPlanned = await planned.pool.open(launch(), chat().handlers, {
      sessionId: 'c1c',
      skillRoots: []
    })
    await connPlanned.close()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(problems).toEqual(['crashed'])

    // 2. Hang watch retirement reports hang_retired, not crashed.
    const hung = fakeCodex()
    const connHung = await hung.pool.open(launch(), chat().handlers, {
      sessionId: 'c2',
      skillRoots: []
    })
    const threadHung = await startThread(connHung)
    void connHung.request('turn/start', { threadId: threadHung, timesOut: true }).catch(() => {})
    await vi.advanceTimersByTimeAsync(CODEX_SHARED_SERVER_HUNG_MS)
    expect(problems).toEqual(['crashed', 'hang_retired'])

    // 3. Unproven stop reports stop_unproven.
    const base = fakeCodex()
    const unprovenPool = withKnownVersion(
      new CodexSharedServerPool(
        async (l, h) => {
          const inner = await base.connect(l, h)
          return { ...inner, close: async () => false }
        },
        undefined,
        () => undefined
      )
    )
    const connUnproven = await unprovenPool.open(launch(), chat().handlers, {
      sessionId: 'c3',
      skillRoots: []
    })
    await connUnproven.close()
    await vi.advanceTimersByTimeAsync(60_000)
    expect(problems).toEqual(['crashed', 'hang_retired', 'stop_unproven'])
    vi.useRealTimers()

    // 4. Opener reports join_failed and system_home_refused, and skips cancelled opens.
    const failOpen = codexConnectionOpener(
      { sharedServers: () => true },
      'c4',
      {},
      {},
      'linux',
      () => ({ open: () => Promise.reject(new Error('boom')) })
    )
    await expect(failOpen(launch(), chat().handlers)).rejects.toThrow('boom')

    const refusedOpen = codexConnectionOpener(
      { sharedServers: () => true },
      'c5',
      {},
      {},
      'linux',
      () => ({
        open: () =>
          Promise.reject(
            new AgentSessionPreSpawnError(new Error('missing'), {
              reason: 'codexSystemHomeMissing'
            })
          )
      })
    )
    await expect(refusedOpen(launch(), chat().handlers)).rejects.toThrow('missing')

    const cancelledOpen = codexConnectionOpener(
      { sharedServers: () => true },
      'c6',
      {},
      { attempt: { cancelled: true } },
      'linux',
      () => ({ open: () => Promise.reject(new Error('cancelled')) })
    )
    await expect(cancelledOpen(launch(), chat().handlers)).rejects.toThrow('cancelled')

    expect(problems).toEqual([
      'crashed',
      'hang_retired',
      'stop_unproven',
      'join_failed',
      'system_home_refused'
    ])
    expect(payloads.map(({ stage }) => stage)).toEqual([
      'running',
      'request_silent',
      'stop',
      'other_join',
      'other_join'
    ])
    expect(
      payloads.every((payload) => codexSharedServerProblemSchema.safeParse(payload).success)
    ).toBe(true)
  })

  it('validates strict enum-only payloads for launch and problem schemas', () => {
    for (const reason of [
      'join_failed',
      'crashed',
      'protocol_failure',
      'hang_retired',
      'stop_unproven',
      'system_home_refused'
    ] as const) {
      expect(codexSharedServerProblemSchema.safeParse({ reason }).success).toBe(true)
    }
    expect(
      codexSharedServerProblemSchema.safeParse({ reason: 'join_failed', path: '/tmp' }).success
    ).toBe(false)
    for (const [key, value] of Object.entries({
      stage: 'someone@example.test',
      error_class: '/tmp/my-codex',
      exit_signal: 'SIGINT',
      codex_version: '0.154.0\n',
      auth_mode: 'account-123',
      reader_paused: 'false'
    })) {
      expect(
        codexSharedServerProblemSchema.safeParse({ reason: 'join_failed', [key]: value }).success
      ).toBe(false)
    }
    for (const reason of [
      'custom_command',
      'tool_front',
      'app_bound',
      'own_run_kept',
      'uncontained'
    ] as const) {
      expect(codexServerLaunchedSchema.safeParse({ mode: 'fallback', reason }).success).toBe(true)
    }
    expect(codexServerLaunchedSchema.safeParse({ mode: 'shared' }).success).toBe(true)
    expect(
      codexServerLaunchedSchema.safeParse({
        mode: 'fallback',
        reason: 'custom_command',
        key: 'secret'
      }).success
    ).toBe(false)
    expect(codexServerStartedSchema.safeParse({ mode: 'shared', relayed: true }).success).toBe(true)
    expect(
      codexServerStartedSchema.safeParse({ mode: 'dedicated', relayed: false, extra: 1 }).success
    ).toBe(false)
    expect(
      codexSharedServerProblemSchema.safeParse({
        reason: 'crashed',
        stage: 'running',
        mode: 'dedicated',
        reattached: true,
        exit_cause: 'input_open'
      }).success
    ).toBe(true)
    expect(
      codexSharedServerProblemSchema.safeParse({
        reason: 'crashed',
        stage: 'running',
        exit_cause: 'Failed reading stdin: /tmp/secret'
      }).success
    ).toBe(false)
  })

  it('reports spawn failures separately from a later silent initialize', async () => {
    const reports: CodexSharedServerProblemFacts['props'][] = []
    setCodexSharedServerProblemTelemetry((reason, { props }) => {
      if (reason === 'join_failed') {
        reports.push(props)
      }
    })
    const initializeSent = Promise.withResolvers<void>()
    const pool = withKnownVersion(
      new CodexSharedServerPool(
        async (spec, handlers) => {
          const connection = await spawnCodexAppServerConnection(spec, handlers)
          if (spec.command === process.execPath) {
            vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'performance'] })
            const request = connection.request
            connection.request = (...args) => {
              const pending = request(...args)
              if (args[0] === 'initialize') {
                initializeSent.resolve()
              }
              return pending
            }
          }
          return connection
        },
        undefined,
        () => undefined
      )
    )
    const open = codexConnectionOpener(
      { sharedServers: () => true },
      'c7',
      {},
      {},
      'linux',
      () => pool
    )
    const cwd = process.cwd()
    await expect(
      open({ command: join(tmpdir(), randomUUID(), 'codex'), cwd, args: [] }, {})
    ).rejects.toMatchObject({ stage: 'spawn' })

    const expected = [{ stage: 'spawn', error_class: 'executable_missing' }]
    if (process.platform !== 'win32') {
      const temp = await mkdtemp(join(tmpdir(), 'orca-codex-spawn-'))
      try {
        const command = join(temp, 'codex')
        await writeFile(command, '#!/bin/sh\n', { mode: 0o600 })
        await expect(open({ command, cwd, args: [] }, {})).rejects.toMatchObject({ stage: 'spawn' })
        expected.push({ stage: 'spawn', error_class: 'spawn_other' })
      } finally {
        await rm(temp, { recursive: true, force: true })
      }
    }

    const failure = open(
      { command: process.execPath, cwd, args: ['-e', 'process.stdin.resume()'] },
      {}
    ).catch((error: unknown) => error)
    await initializeSent.promise
    vi.advanceTimersByTime(30_000)
    vi.useRealTimers()
    expect(await failure).toMatchObject({ stage: 'initialize' })
    expect(reports).toMatchObject([...expected, { stage: 'initialize', error_class: 'timeout' }])
  })

  it.skipIf(process.platform === 'win32')(
    'reports the actual signal when the child dies during initialize',
    async () => {
      const reports: unknown[] = []
      setCodexSharedServerProblemTelemetry((reason, { props }) => {
        reports.push(codexSharedServerProblemSchema.parse({ reason, ...props }))
      })
      const pool = withKnownVersion(
        new CodexSharedServerPool(spawnCodexAppServerConnection, undefined, () => undefined)
      )
      const open = codexConnectionOpener(
        { sharedServers: () => true },
        'initialize-signal',
        {},
        {},
        'linux',
        () => pool
      )
      await expect(
        open(
          {
            command: process.execPath,
            cwd: process.cwd(),
            args: ['-e', "process.stdin.once('data', () => process.kill(process.pid, 'SIGTERM'))"]
          },
          {}
        )
      ).rejects.toMatchObject({ stage: 'initialize' })
      expect(reports).toMatchObject([
        {
          reason: 'join_failed',
          stage: 'initialize',
          error_class: 'signal',
          exit_signal: 'SIGTERM'
        }
      ])
    }
  )

  it('keeps the process age of a reattached server and omits it when unknown', async () => {
    const { connect } = fakeCodex()
    const server = new CodexSharedServer(
      { key: 'kept', launch: launch(), chatEnv: {} },
      () => {},
      connect
    )
    await server.ready
    Object.assign(server.connection, { relay: { reattached: true } })
    server.keep.serverStartTimeMs = Date.now() - 7_200_000
    expect(codexSharedServerProblemFacts(server, 'running').props.server_age).toBe('ge_1h')
    server.keep.serverStartTimeMs = undefined
    expect(codexSharedServerProblemFacts(server, 'running').props).not.toHaveProperty('server_age')
  })

  it('releases a dedupe reservation when telemetry declines the event', async () => {
    const authMode = Promise.withResolvers<'unknown'>()
    const facts = codexSharedServerProblemFacts(null, 'initialize')
    facts.readAuthMode = () => authMode.promise
    const attempts: unknown[] = []
    const report = dedupeCodexSharedServerProblemTelemetry(
      () => true,
      (props) => {
        attempts.push(codexSharedServerProblemSchema.parse(props))
        return attempts.length > 1
      }
    )
    report('join_failed', facts)
    report('join_failed', facts)
    authMode.resolve('unknown')
    await authMode.promise
    expect(attempts).toHaveLength(1)
    report('join_failed', facts)
    await authMode.promise
    report('join_failed', facts)
    await authMode.promise
    expect(attempts).toHaveLength(2)
  })

  it('classifies daemon-stopped relayed exits as relay_stopped instead of exit_code', async () => {
    const relay = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH })
    const child = new RelayedProviderChild({
      channel: relay.channel,
      relayId: 'r',
      pid: 42,
      policy: () => ({ idleStopMs: null, markers: [] })
    })
    await child.start(0)
    const managed = relayedManagedProcess(child)
    relay.sink().exit({ code: 0, signal: null, error: 'line-too-large' })
    await managed.exitPromise
    const exit = codexAppServerExitFacts(managed, false, undefined)
    const { props } = codexSharedServerProblemFacts(null, 'running', { exit })
    expect(props).toMatchObject({
      error_class: 'relay_stopped',
      relay_stop_reason: 'line_too_large',
      exit_code: '0',
      exit_signal: 'none'
    })
    expect(codexSharedServerProblemSchema.safeParse({ reason: 'crashed', ...props }).success).toBe(
      true
    )

    const idle = codexSharedServerProblemFacts(null, 'running', {
      exit: { expected: false, code: null, signal: 'SIGTERM', relayStop: 'idle-stopped' }
    }).props
    expect(idle).toMatchObject({
      error_class: 'relay_stopped',
      relay_stop_reason: 'idle_stopped',
      exit_signal: 'SIGTERM'
    })
    expect(idle).not.toHaveProperty('exit_code')

    // Closed daemon stop classifies as relay_stopped / closed; ownerLost classifies as owner_lost.
    const closedRelay = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH })
    const closedChild = new RelayedProviderChild({
      channel: closedRelay.channel,
      relayId: 'r-closed',
      pid: 43,
      policy: () => ({ idleStopMs: null, markers: [] })
    })
    await closedChild.start(0)
    const closedManaged = relayedManagedProcess(closedChild)
    closedRelay.sink().exit({ code: 0, signal: null, closed: true })
    await closedManaged.exitPromise
    const closedProps = codexSharedServerProblemFacts(null, 'running', {
      exit: codexAppServerExitFacts(closedManaged, false, undefined)
    }).props
    expect(closedProps).toMatchObject({
      error_class: 'relay_stopped',
      relay_stop_reason: 'closed',
      exit_code: '0',
      exit_signal: 'none'
    })
    expect(
      codexSharedServerProblemSchema.safeParse({ reason: 'crashed', ...closedProps }).success
    ).toBe(true)

    const ownerLostRelay = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH })
    const ownerLostChild = new RelayedProviderChild({
      channel: ownerLostRelay.channel,
      relayId: 'r-owner-lost',
      pid: 44,
      policy: () => ({ idleStopMs: null, markers: [] })
    })
    await ownerLostChild.start(0)
    const ownerLostManaged = relayedManagedProcess(ownerLostChild)
    ownerLostRelay.sink().exit({ code: null, signal: null, ownerLost: true })
    await ownerLostManaged.exitPromise
    const ownerLostProps = codexSharedServerProblemFacts(null, 'running', {
      error: Object.assign(new Error('owner killed'), { providerOutcomeLost: true }),
      exit: codexAppServerExitFacts(ownerLostManaged, false, undefined)
    }).props
    expect(ownerLostProps).toMatchObject({ error_class: 'owner_lost', exit_signal: 'none' })
    expect(ownerLostProps).not.toHaveProperty('exit_code')
    expect(
      codexSharedServerProblemSchema.safeParse({ reason: 'crashed', ...ownerLostProps }).success
    ).toBe(true)
  })

  it('skips crashed reports for idle-stopped and cap-stopped exits while keeping closed and output-lost stops', async () => {
    const reported: (CodexSharedServerProblemFacts['props'] & {
      reason: CodexSharedServerProblemReason
    })[] = []
    setCodexServerStartedTelemetry(() => true)
    setCodexSharedServerProblemTelemetry((reason, facts) => {
      reported.push({ reason, ...facts.props })
    })

    for (const relayStop of ['idle-stopped', 'cap-stopped', 'closed', 'line-too-large'] as const) {
      const { servers, pool } = fakeCodex()
      await pool.open(launch(), chat().handlers, { sessionId: `stop-${relayStop}`, skillRoots: [] })
      servers[0]!.handlers.onExit?.(new Error(relayStop), {
        expected: false,
        code: 0,
        signal: null,
        relayStop
      })
    }

    expect(reported).toMatchObject([
      { reason: 'crashed', error_class: 'relay_stopped', relay_stop_reason: 'closed' },
      { reason: 'crashed', error_class: 'relay_stopped', relay_stop_reason: 'line_too_large' }
    ])
    expect(
      reported.every((payload) => codexSharedServerProblemSchema.safeParse(payload).success)
    ).toBe(true)
  })

  it('buckets exit codes into closed enum values and omits exit_code when null', () => {
    for (const [code, bucket] of [
      [0, '0'],
      [1, '1'],
      [2, '2'],
      [101, '101'],
      [128, '128_plus'],
      [137, '128_plus'],
      [42, 'other'],
      [-1, 'other']
    ] as const) {
      const { props } = codexSharedServerProblemFacts(null, 'running', {
        exit: { expected: false, code, signal: null }
      })
      expect(props).toMatchObject({ error_class: 'exit_code', exit_code: bucket })
      expect(
        codexSharedServerProblemSchema.safeParse({ reason: 'crashed', ...props }).success
      ).toBe(true)
    }

    const signaled = codexSharedServerProblemFacts(null, 'running', {
      exit: { expected: false, code: null, signal: 'SIGKILL' }
    }).props
    expect(signaled).toMatchObject({ error_class: 'signal', exit_signal: 'SIGKILL' })
    expect(signaled).not.toHaveProperty('exit_code')
  })

  it.skipIf(process.platform === 'win32')(
    'classifies real-child exit 0 causes across SIGTERM, stdin read errors, and quit pending',
    async () => {
      const starts: { mode: CodexServerMode; relayed: boolean }[] = []
      const problems: (CodexSharedServerProblemFacts['props'] & {
        reason: CodexSharedServerProblemReason
      })[] = []
      setCodexServerStartedTelemetry((mode, relayed) => {
        starts.push({ mode, relayed })
        return true
      })
      setCodexSharedServerProblemTelemetry((reason, { props }) => {
        problems.push({ reason, ...props })
      })

      const serverScript = [
        "const rl = require('node:readline').createInterface({ input: process.stdin });",
        "process.on('SIGTERM', () => process.exit(0));",
        "if (process.argv.includes('ready-signal')) process.stdout.write('ready\\n');",
        "rl.on('line', (line) => {",
        '  const msg = JSON.parse(line);',
        "  if (msg.method === 'initialize') process.stdout.write(JSON.stringify({ id: msg.id, result: {} }) + '\\n');",
        "  if (msg.method === 'initialized' && process.argv.includes('fail-stdin')) {",
        "    process.stderr.write('ERROR codex: Failed reading stdin: bad fd\\n');",
        '    process.exit(0);',
        '  }',
        "  if (msg.method === 'thread/start') process.stdout.write(JSON.stringify({ id: msg.id, result: { thread: { id: 't-1' } } }) + '\\n');",
        '});'
      ].join(' ')
      const home = await mkdtemp(join(tmpdir(), 'orca-codex-cause-'))
      const realLaunch = (tag: string, extraArgs: string[] = []) => ({
        command: process.execPath,
        cwd: process.cwd(),
        args: ['-e', serverScript, '--', ...extraArgs],
        env: { CODEX_HOME: home, ORCA_AGENT_SESSION_ID: tag }
      })
      try {
        // 1. Shared server: SIGTERM -> exit 0 reports input_open or input_closed.
        const sharedExited = Promise.withResolvers<void>()
        const sharedPool = withKnownVersion(
          new CodexSharedServerPool(spawnCodexAppServerConnection, undefined, () => undefined)
        )
        const sharedConn = await sharedPool.open(
          realLaunch('shared-term'),
          { onExit: () => sharedExited.resolve() },
          { sessionId: 'shared-term', skillRoots: [] }
        )
        process.kill(sharedConn.pid!, 'SIGTERM')
        await sharedExited.promise
        expect(problems).toHaveLength(1)
        expect(problems[0]).toMatchObject({
          reason: 'crashed',
          stage: 'running',
          mode: 'shared',
          error_class: 'exit_code',
          exit_code: '0'
        })
        expect(['input_open', 'input_closed']).toContain(problems[0]!.exit_cause)
        expect(problems[0]!.exit_cause).not.toBe('watcher_lost')
        expect(problems[0]!.exit_cause).not.toBe('input_failed')
        expect(problems[0]).not.toHaveProperty('reattached')

        // 2. Separate server: SIGTERM -> exit 0 reports mode dedicated and input_open/input_closed.
        const sepExited = Promise.withResolvers<void>()
        const openSeparate = codexConnectionOpener(
          { sharedServers: () => false },
          'sep-term',
          { codexVersion: '0.167.0' },
          {},
          process.platform
        )
        const sepConn = await openSeparate(realLaunch('sep-term'), {
          onExit: () => sepExited.resolve()
        })
        await initializeCodexAppServerConnection(sepConn, 15_000)
        process.kill(sepConn.pid!, 'SIGTERM')
        await sepExited.promise
        expect(problems).toHaveLength(2)
        expect(problems[1]).toMatchObject({
          reason: 'crashed',
          stage: 'running',
          mode: 'dedicated',
          relayed: false,
          error_class: 'exit_code',
          exit_code: '0',
          codex_version: '0.167.0'
        })
        expect(['input_open', 'input_closed']).toContain(problems[1]!.exit_cause)
        expect(problems[1]!.exit_cause).not.toBe('watcher_lost')
        expect(problems[1]!.exit_cause).not.toBe('input_failed')

        // 3. Stdin read-failure text -> input_failed (enum only).
        const readFailExited = Promise.withResolvers<void>()
        const readFailConn = await openSeparate(realLaunch('sep-read-fail', ['fail-stdin']), {
          onExit: () => readFailExited.resolve()
        })
        await initializeCodexAppServerConnection(readFailConn, 15_000)
        await readFailExited.promise
        expect(problems[2]).toMatchObject({
          reason: 'crashed',
          stage: 'running',
          mode: 'dedicated',
          exit_code: '0',
          exit_cause: 'input_failed'
        })

        // 4. Quit pending -> host_quitting; after quit cancelled -> not host_quitting.
        const quitExited = Promise.withResolvers<void>()
        const quitConn = await openSeparate(realLaunch('sep-quit'), {
          onExit: () => quitExited.resolve()
        })
        await initializeCodexAppServerConnection(quitConn, 15_000)
        markHostQuitPending()
        process.kill(quitConn.pid!, 'SIGTERM')
        await quitExited.promise
        expect(problems[3]!.exit_cause).toBe('host_quitting')

        clearHostQuitPending()
        const afterAbortExited = Promise.withResolvers<void>()
        const afterAbortConn = await openSeparate(realLaunch('sep-after-abort'), {
          onExit: () => afterAbortExited.resolve()
        })
        await initializeCodexAppServerConnection(afterAbortConn, 15_000)
        process.kill(afterAbortConn.pid!, 'SIGTERM')
        await afterAbortExited.promise
        expect(['input_open', 'input_closed']).toContain(problems[4]!.exit_cause)
        expect(problems[4]!.exit_cause).not.toBe('host_quitting')

        expect(starts).toEqual([
          { mode: 'shared', relayed: false },
          { mode: 'dedicated', relayed: false },
          { mode: 'dedicated', relayed: false },
          { mode: 'dedicated', relayed: false },
          { mode: 'dedicated', relayed: false }
        ])

        // 5. Relayed path: real child exiting 0 on SIGTERM keeps input_open/input_closed through providerRelayExit and relayedManagedProcess.
        const relayedSource = spawnManagedProviderProcess(
          realLaunch('relayed-term', ['ready-signal']),
          { site: 'codex-relayed-sigterm-test', allowHost: false }
        )
        const relayedReady = Promise.withResolvers<void>()
        relayedSource.child.stdout.once('data', () => relayedReady.resolve())
        await awaitProviderChildSpawn(relayedSource.child)
        await relayedReady.promise
        process.kill(relayedSource.child.pid!, 'SIGTERM')
        await relayedSource.exitPromise
        expect(['open', 'closed']).toContain(relayedSource.exitStatus?.inputAtExit)
        const wireExit = providerRelayExit(relayedSource.exitStatus!, null, null, false)
        const relay = fakeProviderRelayChannel({ attach: async () => EMPTY_RELAY_ATTACH })
        const relayedChild = new RelayedProviderChild({
          channel: relay.channel,
          relayId: 'r-sigterm',
          pid: relayedSource.child.pid!,
          policy: () => ({ idleStopMs: null, markers: [] })
        })
        await relayedChild.start(0)
        const relayedManaged = relayedManagedProcess(relayedChild)
        relay.sink().exit(wireExit)
        await relayedManaged.exitPromise
        const relayedFacts = codexSharedServerProblemFacts(null, 'running', {
          exit: codexAppServerExitFacts(relayedManaged, false, undefined),
          mode: 'dedicated',
          relayed: true
        }).props
        expect(['input_open', 'input_closed']).toContain(relayedFacts.exit_cause)
        expect(relayedFacts.exit_cause).not.toBe('watcher_lost')
        expect(relayedFacts.exit_cause).not.toBe('input_failed')
        expect(
          codexSharedServerProblemSchema.safeParse({ reason: 'crashed', ...relayedFacts }).success
        ).toBe(true)

        expect(
          problems.every((payload) => codexSharedServerProblemSchema.safeParse(payload).success)
        ).toBe(true)
      } finally {
        await rm(home, { recursive: true, force: true })
      }
    }
  )

  it('caps starts and paired stops at 10 per mode, sends at most one stop per server, and marks reattached separate stops', async () => {
    const starts: { mode: CodexServerMode; relayed: boolean }[] = []
    const problems: Record<string, unknown>[] = []
    setCodexServerStartedTelemetry((mode, relayed) => {
      starts.push({ mode, relayed })
      return true
    })
    setCodexSharedServerProblemTelemetry(
      dedupeCodexSharedServerProblemTelemetry(
        () => true,
        (props) => {
          problems.push(codexSharedServerProblemSchema.parse(props))
          return true
        }
      )
    )

    const exit = { expected: false, code: 0, signal: null } as const
    const expectBatch = (mode: CodexServerMode, offset: number) => {
      expect(starts).toHaveLength(offset + 10)
      expect(starts.slice(offset).every((e) => e.mode === mode && !e.relayed)).toBe(true)
      expect(
        problems
          .slice(offset)
          .every(
            (e) =>
              e.stage === 'running' &&
              e.mode === mode &&
              e.exit_cause === 'unknown' &&
              !('reattached' in e)
          )
      ).toBe(true)
    }

    // 11 shared servers: first 10 each send 1 start and 1 stop; 11th sends neither.
    const { servers, pool } = fakeCodex()
    for (let i = 0; i < 11; i++) {
      await pool.open(launch(`/home/cap-${i}/.codex`), chat().handlers, {
        sessionId: `cap-${i}`,
        skillRoots: []
      })
      servers[i]!.handlers.onExit?.(new Error('exit 0'), exit)
      // Duplicate exit callback on the same counted server must not send a second stop.
      servers[i]!.handlers.onExit?.(new Error('exit 0 again'), exit)
    }
    await vi.waitFor(() => expect(problems).toHaveLength(10))
    expectBatch('shared', 0)

    // 11 separate servers: first 10 each send 1 start and 1 stop; 11th sends neither.
    const separate = fakeCodex()
    const openSeparate = trackSeparateCodexServer(separate.connect, '0.167.0', 'dedicated')
    for (let i = 0; i < 11; i++) {
      await openSeparate(launch(`/home/cap-sep-${i}/.codex`), {})
      separate.servers[i]!.handlers.onInitialized?.()
      separate.servers[i]!.handlers.onExit?.(new Error('exit 0'), exit)
    }
    await vi.waitFor(() => expect(problems).toHaveLength(20))
    expectBatch('dedicated', 10)

    // Reattached separate server: sends no start, fires onInitialized before kept-server return,
    // and marks its stop with reattached: true under once-per-run dedupe.
    installProviderRelayRoute({
      current: async () => null,
      all: async () => [],
      appVersion: 'test',
      idleStopMs: () => null
    })
    const openReattached = async (id: string) => {
      const relay = fakeProviderRelayChannel({
        attach: async () => {
          relay.sink().line('relayInitialize', 0, JSON.stringify({ id: 1, result: {} }))
          return { ...EMPTY_RELAY_ATTACH, initializeResultSent: true }
        }
      })
      Object.assign(relay.channel.client, { ensureConnectedWithin: async () => {} })
      const attach = {
        channel: relay.channel,
        info: {
          relayId: id,
          chatKey: id,
          agent: 'codex-app-server',
          pid: 90,
          spawnedAtMs: 1,
          attached: false,
          exit: null,
          nextSeq: 1,
          ackedSeq: 0,
          pendingCount: 0
        },
        reportsOutputEnded: true,
        daemonInstance: 'd1'
      }
      const open = trackSeparateCodexServer(
        spawnRelayedCodexAppServerConnection({ chatKey: id, attach }),
        '0.167.0',
        'dedicated'
      )
      const conn = await open(launch(`/home/${id}/.codex`), {})
      await initializeCodexAppServerConnection(conn, 15_000)
      conn.relay?.releaseOutput()
      relay.sink().exit({ code: 0, signal: null })
    }
    await openReattached('reattached-sep-1')
    await openReattached('reattached-sep-2')
    await vi.waitFor(() => expect(problems).toHaveLength(21))
    expect(starts).toHaveLength(20)
    expect(problems[20]).toMatchObject({
      reason: 'crashed',
      stage: 'running',
      mode: 'dedicated',
      relayed: true,
      reattached: true,
      exit_code: '0',
      exit_cause: 'unknown',
      codex_version: '0.167.0'
    })
  })
})
