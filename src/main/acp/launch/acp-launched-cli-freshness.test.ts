import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGY_HOST_SELECTION } from '../../antigravity/accounts/agy-account-selection'
import type { StructuredAgentSessionHost } from '../../native-chat/agent-session-wire/host/structured-agent-session-host'
import {
  HOST_TEST_NOW,
  HOST_TEST_SESSION
} from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from '../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { StructuredAgentSessionAdapterRouter } from '../../native-chat/agent-session-wire/providers/structured-agent-session-adapter-router'
import { StructuredAgentRegistry } from '../../native-chat/agent-session-wire/providers/structured-agent-registry'
import { AcpScriptedAgent, deferred } from '../process/testing/acp-scripted-agent.test-support'
import { FakeAcpChild } from '../process/testing/acp-scripted-connection.test-fixture'
import { acpStructuredAgentDefinition } from '../session/acp-structured-agent-definitions'
import { AcpStructuredSessionAdapter } from '../session/acp-structured-session-adapter'
import { AcpLaunchGate } from './acp-launch-gate'
import { AcpCliFreshnessTracker, type AcpLaunchFreshnessInput } from './acp-launched-cli-freshness'
import { acpLaunchSpecFor } from '../../agent-acp/acp-launch-registry'

const cleanups: (() => Promise<void>)[] = []

afterEach(async () => {
  for (const cleanup of cleanups.splice(0).toReversed()) {
    await cleanup()
  }
})

const EXE_NAME = process.platform === 'win32' ? 'agy.exe' : 'agy'

function fakeBinary(label: string): Buffer {
  const magic =
    process.platform === 'win32'
      ? Buffer.from([0x4d, 0x5a, 0x00, 0x00])
      : process.platform === 'darwin'
        ? Buffer.from([0xcf, 0xfa, 0xed, 0xfe])
        : Buffer.from([0x7f, 0x45, 0x4c, 0x46])
  return Buffer.concat([magic, Buffer.from(label)])
}

describe('AcpStructuredSessionAdapter CLI upgrade retirement', () => {
  it('retires an idle Antigravity child after agy -> agy.<ts>.old replacement and resumes on the new binary once', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-acp-adapter-upgrade-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const binary = join(root, EXE_NAME)
    await writeFile(binary, fakeBinary('agy-v1.0.0'), { mode: 0o755 })

    let clock = HOST_TEST_NOW
    AGY_HOST_SELECTION.note({
      selectedAccountId: 'acct-a',
      accounts: [{ id: 'acct-a', email: 'a@example.com' }]
    })
    cleanups.push(async () => {
      AGY_HOST_SELECTION.note({ selectedAccountId: null, accounts: [] })
    })
    const outgrownReasons: string[] = []
    const baseSpec = acpLaunchSpecFor('antigravity')!
    const spec = {
      ...baseSpec,
      resumePreference: 'resume' as const,
      account: {
        ...baseSpec.account,
        prepare: async () => ({ key: 'acct-a', target: 'acct-a' })
      }
    }
    const agents: AcpScriptedAgent[] = []
    let host: StructuredAgentSessionHost | undefined
    const configOptions = [
      {
        id: 'mode',
        category: 'mode',
        name: 'Permission mode',
        type: 'select' as const,
        currentValue: 'default',
        options: [{ value: 'default', name: 'Default' }]
      },
      {
        id: 'model',
        category: 'model',
        name: 'Model',
        type: 'select' as const,
        currentValue: 'gemini-4-neon',
        options: [{ value: 'gemini-4-neon', name: 'gemini-4-neon' }]
      }
    ]
    const launch = async (input?: {
      identity?: { providerHandle?: { nativeId: string } | null }
    }) => {
      const id = input?.identity?.providerHandle?.nativeId
      return {
        spec,
        command: binary,
        prefixArgs: [],
        args: [],
        cwd: root,
        env: {},
        envToDelete: [],
        fullAccess: false,
        resume: id
          ? { sessionId: id, key: id, mayBeUnsaved: async () => false, lossKeys: [] }
          : null
      }
    }
    const adapter = new AcpStructuredSessionAdapter({
      spec,
      resolveLaunch: launch,
      readLaunch: () => launch(),
      dataDirectory: root,
      readProcessStartTime: async () => 1,
      stopGraceMs: 1_000,
      now: () => clock,
      connect: (input, options) => {
        const next = new AcpScriptedAgent()
        const version = agents.length === 0 ? '1.0.0' : '1.1.0'
        next.on('initialize', (req) =>
          next.reply(req, {
            protocolVersion: 1,
            agentInfo: { name: 'agy', version },
            agentCapabilities: { sessionCapabilities: { resume: {} } }
          })
        )
        next.on('session/new', (frame) =>
          next.reply(frame, { sessionId: 'agy-session-1', configOptions })
        )
        next.on('session/resume', (frame) => next.reply(frame, { configOptions }))
        next.on('session/set_config_option', (frame) => next.reply(frame, { configOptions }))
        next.on('session/prompt', (frame) => next.reply(frame, { stopReason: 'end_turn' }))
        agents.push(next)
        return new FakeAcpChild(input, options, next)
      },
      onDispatchSettledLate: (settlement) => host?.mutations.settleLateDispatch(settlement),
      onEvent: (event) => host?.handleAdapterEvent(event)
    })
    const registry = new StructuredAgentRegistry([
      { definition: acpStructuredAgentDefinition(spec), adapter }
    ])
    const router = new StructuredAgentSessionAdapterRouter(registry, () => adapter.closeAll())
    const rig = await createQueuedMessageTestRig({
      attach: {
        provider: 'antigravity',
        agent: 'antigravity',
        providerHandle: undefined,
        accountHome: { variable: 'GEMINI_HOME', path: join(root, 'account') }
      },
      hostDeps: {
        agents: registry,
        adapter: router,
        now: () => clock,
        logger: {
          warn: (_message, meta) => {
            if (meta?.scope === 'outgrown-child' && typeof meta.reason === 'string') {
              outgrownReasons.push(meta.reason)
            }
          },
          error: vi.fn()
        }
      }
    })
    host = rig.host
    cleanups.push(async () => {
      await router.closeAll()
      await rig.dispose()
      agents.forEach((scripted) => scripted.close())
    })

    // First turn starts agent #1 on the original binary.
    expect(await rig.send('hello').result).toMatchObject({ ok: true })
    await vi.waitFor(async () => {
      expect(agents).toHaveLength(1)
      expect(agents[0]!.frames.some((frame) => frame.method === 'session/prompt')).toBe(true)
      expect(adapter.holdsDispatch(HOST_TEST_SESSION)).toBe(false)
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history.ok && !history.page.working).toBe(true)
    })

    // Upgrade agy in place: rename old binary to agy.<ts>.old and write the new binary.
    await rename(binary, `${binary}.1700000099.old`)
    await writeFile(binary, fakeBinary('agy-v1.1.0-upgraded-binary-payload'), { mode: 0o755 })
    clock += 1_000

    // Next send retires agent #1 via cli-upgrade and resumes the chat on agent #2.
    expect(await rig.send('after upgrade').result).toMatchObject({ ok: true })
    await vi.waitFor(async () => {
      expect(agents).toHaveLength(2)
      expect(agents[1]!.frames.find((frame) => frame.method === 'session/resume')).toMatchObject({
        params: { sessionId: 'agy-session-1' }
      })
      expect(agents[1]!.frames.some((frame) => frame.method === 'session/new')).toBe(false)
      expect(agents[1]!.frames.filter((frame) => frame.method === 'session/prompt')).toHaveLength(1)
      expect(adapter.holdsDispatch(HOST_TEST_SESSION)).toBe(false)
      const history = await rig.host.history({ sessionId: HOST_TEST_SESSION, direction: 'tail' })
      expect(history.ok && !history.page.working).toBe(true)
    })
    expect(outgrownReasons).toEqual(['cli-upgrade'])

    // A follow-up send after the cache TTL stays on agent #2 without restarting again.
    clock += 1_000
    expect(await rig.send('still current').result).toMatchObject({ ok: true })
    await vi.waitFor(() => {
      expect(agents).toHaveLength(2)
      expect(agents[1]!.frames.filter((frame) => frame.method === 'session/prompt')).toHaveLength(2)
    })
    expect(outgrownReasons).toEqual(['cli-upgrade'])
  })

  it('invalidates older cached and in-flight stamps when a new chat captures a newer binary', async () => {
    const spec = acpLaunchSpecFor('antigravity')!
    const launch: AcpLaunchFreshnessInput = {
      spec,
      command: join(tmpdir(), EXE_NAME),
      prefixArgs: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: []
    }
    let clock = HOST_TEST_NOW
    const staleInFlight = deferred<string | null>()
    const reads = [
      () => Promise.resolve('stamp-v1'), // chat A baseline
      () => Promise.resolve('stamp-v1'), // chat A caches v1
      () => Promise.resolve('stamp-v2'), // chat B captures v2 while v1 is cached
      () => Promise.resolve('stamp-v2'), // chat B freshness check must not read cached v1
      () => staleInFlight.promise, // chat B starts in-flight read before chat C captures v3
      () => Promise.resolve('stamp-v3'), // chat C captures v3 while staleInFlight is open
      () => Promise.resolve('stamp-v3') // chat C freshness check must not read staleInFlight v2
    ]
    const tracker = new AcpCliFreshnessTracker('antigravity', {
      now: () => clock,
      readStamp: () => reads.shift()!(),
      subscribeUpdates: () => () => undefined
    })
    cleanups.push(async () => tracker.dispose())

    const chatA = await tracker.captureLaunched(launch)
    expect(await tracker.isOutdated(chatA)).toBe(false)

    // External upgrade to v2 within the 500 ms TTL: chat B must not latch outdated from cached v1.
    const chatB = await tracker.captureLaunched(launch)
    expect(await tracker.isOutdated(chatB)).toBe(false)
    expect(chatB.confirmedOutdated).toBe(false)

    // Expire cache, start an in-flight read on v2, then capture chat C on v3 before that read settles.
    clock += 1_000
    const pendingRead = tracker.isOutdated(chatB)
    const chatC = await tracker.captureLaunched(launch)
    staleInFlight.resolve('stamp-v2')
    await pendingRead
    expect(await tracker.isOutdated(chatC)).toBe(false)
    expect(chatC.confirmedOutdated).toBe(false)
    expect(reads).toHaveLength(0)
  })

  it('bounds send-path stamp reads with a timeout, clears inFlight, and retries on the next send', async () => {
    vi.useFakeTimers()
    cleanups.push(async () => {
      vi.useRealTimers()
    })
    const spec = acpLaunchSpecFor('antigravity')!
    const launch: AcpLaunchFreshnessInput = {
      spec,
      command: join(tmpdir(), EXE_NAME),
      prefixArgs: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: []
    }
    const stalledSendRead = deferred<string | null>()
    let calls = 0
    const tracker = new AcpCliFreshnessTracker('antigravity', {
      readTimeoutMs: 250,
      readStamp: () => {
        calls += 1
        if (calls === 1) {
          return Promise.resolve('stamp-v1')
        }
        if (calls === 2) {
          return stalledSendRead.promise
        }
        return Promise.resolve('stamp-v2')
      },
      subscribeUpdates: () => () => undefined
    })
    cleanups.push(async () => tracker.dispose())

    const chat = await tracker.captureLaunched(launch)
    expect(chat.initialStamp).toBe('stamp-v1')
    expect(chat.baselineStatus).toBe('captured')
    expect(vi.getTimerCount()).toBe(0)

    // Send-path read times out -> treated as not outdated, null is not cached, inFlight is cleared.
    const timedOutCheck = tracker.isOutdated(chat)
    await vi.advanceTimersByTimeAsync(250)
    expect(await timedOutCheck).toBe(false)
    expect(chat.confirmedOutdated).toBe(false)
    expect(vi.getTimerCount()).toBe(0)

    // Late resolution of the timed-out read must not populate cache or block a fresh retry.
    stalledSendRead.resolve('stamp-v1')
    await Promise.resolve()

    // Subsequent send starts a new read and clears its timer when the read finishes early.
    expect(await tracker.isOutdated(chat)).toBe(true)
    expect(chat.confirmedOutdated).toBe(true)
    expect(vi.getTimerCount()).toBe(0)
    expect(calls).toBe(3)
  })

  it('bounds stalled pre-spawn capture with a timeout, logs unknown baseline, and does not falsely restart', async () => {
    vi.useFakeTimers()
    cleanups.push(async () => {
      vi.useRealTimers()
    })
    const spec = acpLaunchSpecFor('antigravity')!
    const launch: AcpLaunchFreshnessInput = {
      spec,
      command: join(tmpdir(), EXE_NAME),
      prefixArgs: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: []
    }
    const stalledSpawnRead = deferred<string | null>()
    const warnings: { message: string; fields: Record<string, unknown> }[] = []
    let calls = 0
    const tracker = new AcpCliFreshnessTracker('antigravity', {
      captureTimeoutMs: 250,
      readStamp: () => {
        calls += 1
        return calls === 1 ? stalledSpawnRead.promise : Promise.resolve('stamp-v2')
      },
      logger: {
        warn: (message, fields) => warnings.push({ message, fields }),
        error: vi.fn()
      },
      subscribeUpdates: () => () => undefined
    })
    cleanups.push(async () => tracker.dispose())

    const capturePromise = tracker.captureLaunched(launch)
    await vi.advanceTimersByTimeAsync(250)
    const chat = await capturePromise
    expect(chat.initialStamp).toBeNull()
    expect(chat.baselineStatus).toBe('unknown')
    expect(vi.getTimerCount()).toBe(0)
    expect(calls).toBe(1)
    expect(warnings).toEqual([
      {
        message: 'Could not capture ACP CLI baseline stamp before spawn',
        fields: {
          scope: 'acp-cli-freshness',
          agent: 'antigravity',
          command: launch.command,
          reason: 'timeout',
          attempts: 1
        }
      }
    ])

    // Late resolution must not break anything, and unknown baseline never falsely triggers restart.
    stalledSpawnRead.resolve('stamp-v1')
    await Promise.resolve()
    tracker.noteCliUpdateFinished()
    expect(await tracker.isOutdated(chat)).toBe(false)
    expect(chat.confirmedOutdated).toBe(false)
    expect(calls).toBe(1)
  })

  it('aborts pre-spawn capture immediately on signal cancellation during reads and retry backoff', async () => {
    vi.useFakeTimers()
    cleanups.push(async () => {
      vi.useRealTimers()
    })
    const spec = acpLaunchSpecFor('antigravity')!
    const launch: AcpLaunchFreshnessInput = {
      spec,
      command: join(tmpdir(), EXE_NAME),
      prefixArgs: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: []
    }
    const stalled = deferred<string | null>()
    const warnings: unknown[] = []
    let calls = 0
    const tracker = new AcpCliFreshnessTracker('antigravity', {
      captureTimeoutMs: 1_000,
      captureRetryDelayMs: 50,
      readStamp: () => {
        calls += 1
        return calls === 1 ? stalled.promise : Promise.resolve(null)
      },
      logger: {
        warn: (message, fields) => warnings.push({ message, fields }),
        error: vi.fn()
      },
      subscribeUpdates: () => () => undefined
    })
    cleanups.push(async () => tracker.dispose())

    // 1) Already aborted signal never calls readStamp.
    const preAborted = new AbortController()
    preAborted.abort(new Error('already cancelled'))
    await expect(tracker.captureLaunched(launch, preAborted.signal)).rejects.toThrow(
      'already cancelled'
    )
    expect(calls).toBe(0)
    expect(vi.getTimerCount()).toBe(0)

    // 2) Abort while read is stalled unwinds immediately and cleans up timers.
    const duringRead = new AbortController()
    const stalledCapture = tracker.captureLaunched(launch, duringRead.signal)
    await Promise.resolve()
    expect(calls).toBe(1)
    duringRead.abort(new Error('cancelled mid-read'))
    await expect(stalledCapture).rejects.toThrow('cancelled mid-read')
    expect(vi.getTimerCount()).toBe(0)
    stalled.resolve('stamp-v1')
    await Promise.resolve()

    // 3) Abort during retry backoff unwinds immediately without a second attempt.
    const duringBackoff = new AbortController()
    const retryCapture = tracker.captureLaunched(launch, duringBackoff.signal)
    await Promise.resolve()
    await Promise.resolve()
    expect(calls).toBe(2)
    duringBackoff.abort(new Error('cancelled during backoff'))
    await expect(retryCapture).rejects.toThrow('cancelled during backoff')
    expect(vi.getTimerCount()).toBe(0)
    expect(calls).toBe(2)
    expect(warnings).toEqual([])
  })

  it('retries transient pre-spawn stamp read failures and detects later upgrades once captured', async () => {
    vi.useFakeTimers()
    cleanups.push(async () => {
      vi.useRealTimers()
    })
    const spec = acpLaunchSpecFor('antigravity')!
    const launch: AcpLaunchFreshnessInput = {
      spec,
      command: join(tmpdir(), EXE_NAME),
      prefixArgs: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: []
    }
    const warnings: unknown[] = []
    let calls = 0
    const tracker = new AcpCliFreshnessTracker('antigravity', {
      captureMaxAttempts: 3,
      captureRetryDelayMs: 20,
      readStamp: () => {
        calls += 1
        if (calls === 1) {
          return Promise.reject(new Error('EBUSY'))
        }
        if (calls === 2) {
          return Promise.resolve(null)
        }
        if (calls === 3) {
          return Promise.resolve('stamp-v1')
        }
        return Promise.resolve('stamp-v2')
      },
      logger: {
        warn: (message, fields) => warnings.push({ message, fields }),
        error: vi.fn()
      },
      subscribeUpdates: () => () => undefined
    })
    cleanups.push(async () => tracker.dispose())

    const capturePromise = tracker.captureLaunched(launch)
    await vi.advanceTimersByTimeAsync(40)
    const chat = await capturePromise
    expect(chat.initialStamp).toBe('stamp-v1')
    expect(chat.baselineStatus).toBe('captured')
    expect(calls).toBe(3)
    expect(warnings).toEqual([])
    expect(vi.getTimerCount()).toBe(0)

    expect(await tracker.isOutdated(chat)).toBe(true)
    expect(chat.confirmedOutdated).toBe(true)
  })

  it('records explicit unknown baseline and logs a warning when pre-spawn retries are exhausted', async () => {
    vi.useFakeTimers()
    cleanups.push(async () => {
      vi.useRealTimers()
    })
    const spec = acpLaunchSpecFor('antigravity')!
    const launch: AcpLaunchFreshnessInput = {
      spec,
      command: join(tmpdir(), EXE_NAME),
      prefixArgs: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: []
    }
    const warnings: { message: string; fields: Record<string, unknown> }[] = []
    let calls = 0
    const tracker = new AcpCliFreshnessTracker('antigravity', {
      captureMaxAttempts: 3,
      captureRetryDelayMs: 20,
      readStamp: () => {
        calls += 1
        return calls === 2 ? Promise.resolve(null) : Promise.reject(new Error('ENOENT'))
      },
      logger: {
        warn: (message, fields) => warnings.push({ message, fields }),
        error: vi.fn()
      },
      subscribeUpdates: () => () => undefined
    })
    cleanups.push(async () => tracker.dispose())

    const capturePromise = tracker.captureLaunched(launch)
    await vi.advanceTimersByTimeAsync(40)
    const chat = await capturePromise
    expect(chat.initialStamp).toBeNull()
    expect(chat.baselineStatus).toBe('unknown')
    expect(calls).toBe(3)
    expect(vi.getTimerCount()).toBe(0)
    expect(warnings).toEqual([
      {
        message: 'Could not capture ACP CLI baseline stamp before spawn',
        fields: {
          scope: 'acp-cli-freshness',
          agent: 'antigravity',
          command: launch.command,
          reason: 'read-failed',
          attempts: 3
        }
      }
    ])

    tracker.noteCliUpdateFinished()
    expect(await tracker.isOutdated(chat)).toBe(false)
    expect(chat.confirmedOutdated).toBe(false)
    expect(calls).toBe(3)
  })

  it('releases Antigravity launchGate and spawn window without spawning when aborted during pre-spawn capture', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-acp-gate-abort-'))
    cleanups.push(() => rm(root, { recursive: true, force: true }))
    const launchGate = new AcpLaunchGate('Antigravity')
    const baseSpec = acpLaunchSpecFor('antigravity')!
    const spec = {
      ...baseSpec,
      launchGate,
      privateTempDirectory: undefined,
      launchAccount: undefined,
      account: {
        ...baseSpec.account,
        prepare: async () => ({ key: 'acct-a', target: 'acct-a' })
      }
    }
    const stalledRead = deferred<string | null>()
    const readStarted = deferred<void>()
    let readCalls = 0
    const tracker = new AcpCliFreshnessTracker('antigravity', {
      captureTimeoutMs: 60_000,
      readStamp: () => {
        readCalls += 1
        if (readCalls === 1) {
          readStarted.resolve()
          return stalledRead.promise
        }
        return Promise.resolve('stamp-v1')
      },
      subscribeUpdates: () => () => undefined
    })

    const released: number[] = []
    let launchCount = 0
    const connectSpy = vi.fn((input, options) => {
      const next = new AcpScriptedAgent()
      next.on('initialize', (req) =>
        next.reply(req, {
          protocolVersion: 1,
          agentInfo: { name: 'agy', version: '1.0.0' },
          agentCapabilities: { sessionCapabilities: { resume: {} } }
        })
      )
      next.on('session/new', (frame) => next.reply(frame, { sessionId: 'agy-session-1' }))
      cleanups.push(async () => next.close())
      return new FakeAcpChild(input, options, next)
    })
    const makeLaunch = async () => {
      const id = ++launchCount
      return {
        spec,
        command: join(root, EXE_NAME),
        prefixArgs: [],
        args: [],
        cwd: root,
        env: {},
        envToDelete: [],
        fullAccess: false,
        resume: null,
        release: async () => {
          released.push(id)
        }
      }
    }
    const adapter = new AcpStructuredSessionAdapter({
      spec,
      resolveLaunch: makeLaunch,
      readLaunch: makeLaunch,
      dataDirectory: root,
      readProcessStartTime: async () => 1,
      stopGraceMs: 1_000,
      cliFreshnessTracker: tracker,
      connect: connectSpy
    })
    cleanups.push(async () => {
      await adapter.closeAll()
    })

    const accountHome = { variable: 'GEMINI_HOME', path: join(root, 'account') }
    const acquireInput = (sessionId: string) => ({
      identity: {
        sessionId,
        workspaceId: 'ws-1',
        hostId: 'local',
        provider: 'antigravity',
        agent: 'antigravity',
        cwd: root,
        providerHandle: null
      },
      fence: 1,
      spawnToken: `spawn-${sessionId}`,
      launch: {
        location: {
          executionHostId: 'local' as const,
          wslDistro: null,
          workspaceId: 'ws-1',
          workspaceKind: 'folder' as const
        },
        accountHome
      },
      events: {
        publish: () => undefined,
        appendItem: () => Promise.resolve(),
        appendTombstone: () => Promise.resolve(),
        tryAppendTransition: () => ({ accepted: true as const })
      }
    })

    const firstAcquire = adapter.acquire(acquireInput('session-1'))
    const firstResult = firstAcquire.catch((error: unknown) => error)
    await readStarted.promise
    expect(connectSpy).not.toHaveBeenCalled()

    // Simulates auth-settings update running under Antigravity's launchGate.run().
    const gateResult = await launchGate.run(
      async () => {},
      async () => 'auth-updated'
    )
    expect(gateResult).toBe('auth-updated')
    const abortError = await firstResult
    expect(abortError).toBeInstanceOf(Error)
    if (abortError instanceof Error) {
      expect(abortError.message).toMatch(/closed while starting/i)
    }
    expect(connectSpy).not.toHaveBeenCalled()
    expect(released).toEqual([1])

    // Unblock late read and verify a subsequent acquire on the same account home succeeds cleanly.
    stalledRead.resolve('stamp-late')
    const secondAcquire = await adapter.acquire(acquireInput('session-2'))
    expect(secondAcquire.process.pid).toBeGreaterThan(0)
    expect(connectSpy).toHaveBeenCalledTimes(1)
  })

  it('revokes both non-bypass and bypass in-flight stamp reads even after >128 other key invalidations', async () => {
    const spec = acpLaunchSpecFor('antigravity')!
    const launchFor = (name: string): AcpLaunchFreshnessInput => ({
      spec,
      command: join(tmpdir(), `${name}-${EXE_NAME}`),
      prefixArgs: [],
      cwd: tmpdir(),
      env: {},
      envToDelete: []
    })
    const primaryLaunch = launchFor('primary')
    let clock = HOST_TEST_NOW
    const staleNonBypass = deferred<string | null>()
    const staleBypass = deferred<string | null>()
    let nextPrimaryRead: () => Promise<string | null> = () => Promise.resolve('stamp-v1')
    const tracker = new AcpCliFreshnessTracker('antigravity', {
      now: () => clock,
      readStamp: (target) =>
        target.command === primaryLaunch.command ? nextPrimaryRead() : Promise.resolve('other'),
      subscribeUpdates: () => () => undefined
    })
    cleanups.push(async () => tracker.dispose())

    const chatA = await tracker.captureLaunched(primaryLaunch)

    // 1) Non-bypass in-flight read revoked by captureLaunched, followed by 140 other key invalidations.
    nextPrimaryRead = () => staleNonBypass.promise
    const pendingNonBypass = tracker.isOutdated(chatA)
    nextPrimaryRead = () => Promise.resolve('stamp-v2')
    const chatB = await tracker.captureLaunched(primaryLaunch)
    for (let i = 0; i < 140; i += 1) {
      await tracker.captureLaunched(launchFor(`other-a-${i}`))
    }
    staleNonBypass.resolve('stamp-v1')
    await pendingNonBypass
    nextPrimaryRead = () => Promise.resolve('stamp-v2')
    expect(await tracker.isOutdated(chatB)).toBe(false)
    expect(chatB.confirmedOutdated).toBe(false)

    // 2) Bypass in-flight read (updatePending = true) revoked by captureLaunched + >128 other invalidations.
    clock += 1_000
    tracker.noteCliUpdateFinished()
    nextPrimaryRead = () => staleBypass.promise
    const pendingBypass = tracker.isOutdated(chatB)
    nextPrimaryRead = () => Promise.resolve('stamp-v3')
    const chatC = await tracker.captureLaunched(primaryLaunch)
    for (let i = 0; i < 140; i += 1) {
      await tracker.captureLaunched(launchFor(`other-b-${i}`))
    }
    staleBypass.resolve('stamp-v2')
    await pendingBypass
    nextPrimaryRead = () => Promise.resolve('stamp-v3')
    expect(await tracker.isOutdated(chatC)).toBe(false)
    expect(chatC.confirmedOutdated).toBe(false)
  })
})
