import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV } from '../../../../shared/agent-session/lifecycle/launch/agent-session-caller-env'
import {
  DaemonConnectionLostError,
  DaemonRequestNotWrittenError,
  DaemonRequestTimeoutError
} from '../../../daemon/protocol/daemon-errors'
import type {
  ProviderRelaySpawnResult,
  ProviderRelaySpawnSpec
} from '../../../daemon/protocol/daemon-provider-relay-protocol'
import { ProviderRelayHost } from '../../../daemon/provider-relay/provider-relay-host'
import { DaemonClient } from '../../../daemon/transport/client/daemon-client'
import {
  installProviderRelayRoute,
  KeptProviderRelayUnreachableError,
  launchRelayedProviderProcess
} from '../../../provider-relay/app-provider-relays'
import {
  pinProviderRelayFront,
  ProviderRelayFrontMovedError,
  takeProviderRelayFrontPin,
  takeProviderRelayFrontRefused
} from '../../../provider-relay/provider-relay-front-pins'
import { ProviderRelayChannel } from '../../../provider-relay/provider-relay-channel'
import { spawnSettlingUnanswered } from '../../../provider-relay/provider-relay-unanswered-spawn'
import { codexAcquireFailure } from '../../app-server/codex-startup-outcome'
import { CODEX_RELAY_WORK_MARKERS } from '../../app-server/codex-app-server-relay'
import { failedAcquisitionSettlement } from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-failed-create-refusal'
import { structuredAgentSessionStartReplay } from '../../../native-chat/agent-session-wire/startup/structured-agent-session-start-replay'
import { createStructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import { createQueuedMessageTestRig } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig.test-fixture'
import { HOST_TEST_SESSION as SESSION } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-host-test-data.test-fixture'
import { eventually } from '../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import type { StructuredAgentSessionAdapter } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'

const clearPins = (id: string) => (takeProviderRelayFrontPin(id), takeProviderRelayFrontRefused(id))
const INSTANCE = 'daemon-start-1'
const tempDirs: string[] = []

afterEach(async () => {
  installProviderRelayRoute(null)
  clearPins(SESSION)
  await Promise.all(tempDirs.splice(0).map((dir) => rm(dir, { recursive: true, force: true })))
})

function relayClient(options: {
  instance?: () => string | null
  connected?: () => boolean
  lastHelloInstance?: () => string | null
  generation?: () => number
  lastHelloGeneration?: () => number | null
  failConnect?: () => boolean
  onSpawn: (payload: unknown) => Promise<ProviderRelaySpawnResult>
  onList?: () => Promise<unknown>
  onClose?: (payload: unknown) => Promise<unknown>
}): DaemonClient {
  const getInstance = options.instance ?? (() => INSTANCE)
  const getConnected = options.connected ?? (() => getInstance() !== null)
  const getGeneration = options.generation ?? (() => 1)
  const getLastHelloGeneration =
    options.lastHelloGeneration ?? (() => (getLastHello() ? getGeneration() : null))
  const getLastHello =
    options.lastHelloInstance ??
    (() => {
      const launchNonce = getInstance()
      if (launchNonce) {
        lastSeen = launchNonce
      }
      return lastSeen
    })
  let lastSeen: string | null = getInstance()
  const fake = {
    ensureConnectedWithin: async () => {
      if (options.failConnect?.()) {
        throw new Error('disconnected')
      }
    },
    isConnected: () => getConnected(),
    getDaemonIdentity: () => {
      const launchNonce = getInstance()
      return launchNonce ? { providerRelay: true, pid: 101, launchNonce } : null
    },
    getLastHelloDaemonIdentity: () => {
      const launchNonce = getLastHello()
      return launchNonce ? { providerRelay: true, pid: 101, launchNonce } : null
    },
    getAuthenticatedConnectionGeneration: () => (getInstance() ? getGeneration() : null),
    getLastAuthenticatedConnectionGeneration: () => getLastHelloGeneration(),
    onEvent: () => () => {},
    onConnectionClosed: () => () => {},
    onDisconnected: () => () => {},
    request: async (type: string, payload?: unknown) => {
      if (type === 'probeProviderCwd') {
        return { outcome: 'ok' }
      }
      if (type === 'relaySpawn') {
        return options.onSpawn(payload)
      }
      if (type === 'relayList') {
        return (await options.onList?.()) ?? { relays: [] }
      }
      if (type === 'relayClose') {
        return (await options.onClose?.(payload)) ?? { closed: true }
      }
      return {}
    }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the relay launch path reads only these DaemonClient members
  return fake as unknown as DaemonClient
}

function installRoute(client: DaemonClient) {
  installProviderRelayRoute({
    current: async () => client,
    all: async () => [client],
    appVersion: '1.0.0',
    idleStopMs: () => null
  })
}

function launchCodex(
  chatKey: string,
  spawnToken: string | undefined,
  extra?: Pick<
    Parameters<typeof launchRelayedProviderProcess>[1],
    'only' | 'beforeSpawn' | 'assertBeforeSpawn'
  >,
  cwd = '/'
) {
  const env: Record<string, string> = spawnToken
    ? { [ORCA_AGENT_SESSION_SPAWN_TOKEN_ENV]: spawnToken }
    : {}
  return launchRelayedProviderProcess(
    { command: 'codex', args: [], cwd, env },
    { chatKey, markers: CODEX_RELAY_WORK_MARKERS, ...extra }
  )
}

async function createClosedRelayHost(acceptsWork = () => false) {
  const dir = await mkdtemp(join(tmpdir(), 'orca-codex-no-spawn-'))
  tempDirs.push(dir)
  return new ProviderRelayHost({
    runtimeDir: dir,
    appVersion: '1.0.0',
    entryPath: null,
    daemonInstance: INSTANCE,
    platform: 'linux',
    acceptsWork,
    onLiveCountChanged: () => {},
    log: () => {}
  })
}

describe('DaemonClient request-entry no-write error', () => {
  it('throws DaemonRequestNotWrittenError when no control socket exists', async () => {
    const client = new DaemonClient({ socketPath: '/nonexistent', tokenPath: '/nonexistent' })
    const error = await client.request('relaySpawn', {}).catch((caught: unknown) => caught)
    expect(error).toBeInstanceOf(DaemonRequestNotWrittenError)
    expect(error).toBeInstanceOf(DaemonConnectionLostError)
    expect(error).toMatchObject({
      reason: 'no-control-socket',
      delivery: 'not-written',
      message: 'Not connected'
    })
  })
})

describe('queued Codex send replay on provably unsent relay spawn', () => {
  it('replays once on request-entry no-control-socket error and re-resolves tools without front', async () => {
    const sessionId = `${SESSION}-no-socket`
    clearPins(sessionId)
    const warn = vi.fn()
    const frontFlags: boolean[] = []
    const attempts: number[] = []
    const settledFences: number[] = []
    let releaseSeen = 0
    let connected = true
    installRoute(
      relayClient({
        instance: () => (connected ? INSTANCE : null),
        connected: () => connected,
        lastHelloInstance: () => INSTANCE,
        onSpawn: async () => {
          connected = false
          throw new DaemonRequestNotWrittenError('no-control-socket')
        }
      })
    )
    let armed = false
    const rig = await createQueuedMessageTestRig({
      sessionId,
      restartable: true,
      probeOwner: async () => ({ outcome: 'pid-absent' }),
      hostDeps: { logger: { ...createStructuredAgentSessionLogger(), warn } },
      wrapAdapter: (scripted: StructuredAgentSessionAdapter): StructuredAgentSessionAdapter => ({
        ...scripted,
        releaseAcquisition: async (input) => {
          if (armed) {
            releaseSeen += 1
          }
          return scripted.releaseAcquisition?.(input) ?? true
        },
        acquire: async (input) => {
          if (!armed) {
            return scripted.acquire(input)
          }
          attempts.push(attempts.length + 1)
          settledFences.push(rig.store.getRecord(sessionId)!.lease.runtimeFence)
          const mayFront = !takeProviderRelayFrontRefused(sessionId)
          frontFlags.push(mayFront)
          if (mayFront) {
            pinProviderRelayFront({ chatKey: sessionId, spawnToken: input.spawnToken }, INSTANCE)
            try {
              await launchCodex(sessionId, input.spawnToken)
            } catch (error) {
              throw codexAcquireFailure(error)
            }
          }
          return scripted.acquire(input)
        }
      })
    })
    try {
      await rig.quitRestartHostProcess()
      armed = true
      const fence = rig.store.getRecord(sessionId)!.lease.runtimeFence
      const startsBefore = rig.starts.mock.calls.length
      const { id, result } = rig.send('Run after unsent spawn.', undefined, { fence })
      expect(await result).toMatchObject({ ok: true })
      await eventually(async () => expect((await rig.submission(id))?.handedOverAt).toBeDefined())
      expect(attempts).toEqual([1, 2])
      expect(frontFlags).toEqual([true, false])
      expect(releaseSeen).toBeGreaterThanOrEqual(1)
      expect(settledFences[1]).toBeGreaterThan(settledFences[0])
      expect(rig.starts.mock.calls.length).toBe(startsBefore + 1)
      const replayLogs = warn.mock.calls
        .map(([, fields]) => fields)
        .filter((fields) => fields && fields.scope === 'start-replay')
      expect(replayLogs).toEqual([
        expect.objectContaining({
          replay: 'codex-relay-no-spawn',
          decision: 'replay',
          noSpawnReason: 'no-control-socket'
        }),
        expect.objectContaining({
          replay: 'codex-relay-no-spawn',
          outcome: 'ready',
          noSpawnReason: 'no-control-socket'
        })
      ])
    } finally {
      clearPins(sessionId)
      await rig.dispose()
    }
  })

  it('replays once on real ProviderRelayHost daemon-not-accepting refusal and spends its allowance if refused again', async () => {
    const sessionId = `${SESSION}-daemon-refused`
    const warn = vi.fn()
    const host = await createClosedRelayHost(() => false)
    let attempts = 0
    installRoute(
      relayClient({
        onSpawn: (payload) => {
          const record = typeof payload === 'object' && payload !== null ? payload : undefined
          const spec =
            record && 'spec' in record && typeof record.spec === 'object' && record.spec !== null
              ? (record.spec satisfies object)
              : undefined
          const chatKey = record && 'chatKey' in record ? record.chatKey : undefined
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: relaySpawn payloads come directly from ProviderRelayChannel.spawn
          return host.spawn(spec as ProviderRelaySpawnSpec | undefined, chatKey)
        }
      })
    )
    let armed = false
    let refuseSecondAttemptToo = false
    const rig = await createQueuedMessageTestRig({
      sessionId,
      restartable: true,
      probeOwner: async () => ({ outcome: 'pid-absent' }),
      hostDeps: { logger: { ...createStructuredAgentSessionLogger(), warn } },
      wrapAdapter: (scripted: StructuredAgentSessionAdapter): StructuredAgentSessionAdapter => ({
        ...scripted,
        acquire: async (input) => {
          if (!armed) {
            return scripted.acquire(input)
          }
          attempts += 1
          if (refuseSecondAttemptToo || attempts === 1) {
            const mayFront = !takeProviderRelayFrontRefused(sessionId)
            if (mayFront || refuseSecondAttemptToo) {
              pinProviderRelayFront({ chatKey: sessionId, spawnToken: input.spawnToken }, INSTANCE)
              try {
                await launchCodex(sessionId, input.spawnToken)
              } catch (error) {
                throw codexAcquireFailure(error)
              }
            }
          }
          return scripted.acquire(input)
        }
      })
    })
    try {
      await rig.quitRestartHostProcess()
      armed = true
      const fence1 = rig.store.getRecord(sessionId)!.lease.runtimeFence
      const first = rig.send('Replay succeeds.', undefined, { fence: fence1 })
      expect(await first.result).toMatchObject({ ok: true })
      await eventually(async () =>
        expect((await rig.submission(first.id))?.handedOverAt).toBeDefined()
      )
      expect(attempts).toBe(2)

      await rig.quitRestartHostProcess()
      warn.mockClear()
      attempts = 0
      refuseSecondAttemptToo = true
      const fence2 = rig.store.getRecord(sessionId)!.lease.runtimeFence
      const second = rig.send('Replay refused twice.', undefined, { fence: fence2 })
      expect(await second.result).toMatchObject({ ok: true })
      await eventually(async () =>
        expect((await rig.submission(second.id))?.rejection).toBeDefined()
      )
      expect(attempts).toBe(2)
      const replayLogs = warn.mock.calls
        .map(([, fields]) => fields)
        .filter((fields) => fields && fields.scope === 'start-replay')
      expect(replayLogs.map((entry) => entry.decision ?? entry.outcome)).toEqual([
        'replay',
        'sameAnswer',
        'spent'
      ])
      expect(replayLogs.every((entry) => entry.noSpawnReason === 'daemon-not-accepting')).toBe(true)
    } finally {
      clearPins(sessionId)
      await host.dispose()
      await rig.dispose()
    }
  })

  it('never replays bare unavailable, spoofed noSpawn, plain Not connected, or unproven cleanup', async () => {
    const cases: {
      name: string
      mode:
        | 'bare-unavailable'
        | 'spoofed-no-socket'
        | 'plain-error'
        | 'unproven-cleanup'
        | 'daemon-switched'
    }[] = [
      { name: 'bare-unavailable', mode: 'bare-unavailable' },
      { name: 'spoofed-no-socket', mode: 'spoofed-no-socket' },
      { name: 'plain-error', mode: 'plain-error' },
      { name: 'unproven-cleanup', mode: 'unproven-cleanup' },
      { name: 'daemon-switched', mode: 'daemon-switched' }
    ]
    for (const testCase of cases) {
      const sessionId = `${SESSION}-${testCase.name}`
      const warn = vi.fn()
      let instance: string | null = INSTANCE
      installRoute(
        relayClient({
          instance: () => instance,
          onSpawn: async () => {
            if (testCase.mode === 'bare-unavailable') {
              return { refused: 'unavailable' }
            }
            if (testCase.mode === 'spoofed-no-socket') {
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests runtime validation against spoofed wire payloads
              return { refused: 'unavailable', noSpawn: 'no-control-socket' } as never
            }
            if (testCase.mode === 'plain-error') {
              throw new Error('Not connected')
            }
            if (testCase.mode === 'daemon-switched') {
              instance = 'daemon-start-2'
              return { refused: 'unavailable', noSpawn: 'daemon-not-accepting' }
            }
            throw new DaemonRequestNotWrittenError('no-control-socket')
          }
        })
      )
      let armed = false
      let attempts = 0
      const rig = await createQueuedMessageTestRig({
        sessionId,
        restartable: true,
        probeOwner: async () => ({ outcome: 'pid-absent' }),
        hostDeps: { logger: { ...createStructuredAgentSessionLogger(), warn } },
        wrapAdapter: (scripted: StructuredAgentSessionAdapter): StructuredAgentSessionAdapter => ({
          ...scripted,
          releaseAcquisition: async (input) =>
            testCase.mode === 'unproven-cleanup' && armed
              ? false
              : (scripted.releaseAcquisition?.(input) ?? true),
          acquire: async (input) => {
            if (!armed) {
              return scripted.acquire(input)
            }
            attempts += 1
            pinProviderRelayFront({ chatKey: sessionId, spawnToken: input.spawnToken }, INSTANCE)
            try {
              await launchCodex(sessionId, input.spawnToken)
            } catch (error) {
              throw codexAcquireFailure(error)
            }
            return scripted.acquire(input)
          }
        })
      })
      try {
        await rig.quitRestartHostProcess()
        armed = true
        const fence = rig.store.getRecord(sessionId)!.lease.runtimeFence
        const sent = rig.send(`No replay: ${testCase.name}.`, undefined, { fence })
        expect(await sent.result).toMatchObject({ ok: true })
        await eventually(async () =>
          expect((await rig.submission(sent.id))?.rejection).toBeDefined()
        )
        expect(attempts, testCase.name).toBe(1)
        const replayLogs = warn.mock.calls
          .map(([, fields]) => fields)
          .filter((fields) => fields && fields.scope === 'start-replay')
        expect(replayLogs, testCase.name).toEqual([])
      } finally {
        clearPins(sessionId)
        await rig.dispose()
      }
    }
  })

  it('treats plain DaemonConnectionLostError and suppressed spawn replies as unknown delivery and closes orphans', async () => {
    const plainLostChat = `${SESSION}-plain-conn-lost`
    const lostChannel = new ProviderRelayChannel(
      relayClient({
        onSpawn: async () => {
          throw new DaemonConnectionLostError('Not connected')
        }
      })
    )
    const plainLost = await spawnSettlingUnanswered(
      lostChannel,
      plainLostChat,
      () =>
        lostChannel.spawn(
          {
            command: 'codex',
            args: [],
            cwd: '/',
            env: {},
            ownerExecutable: '/usr/bin/orca-provider-exec'
          },
          plainLostChat,
          { idleStopMs: null, markers: [] },
          'codex'
        ),
      undefined,
      INSTANCE
    ).catch((error: unknown) => error)
    expect(plainLost).toBeInstanceOf(KeptProviderRelayUnreachableError)
    expect(
      failedAcquisitionSettlement(plainLost, { record: null, newSession: false }).exitProof
    ).toBe('unproven')

    const timeoutChat = `${SESSION}-suppressed-reply`
    const closed: unknown[] = []
    installRoute(
      relayClient({
        onSpawn: async () => {
          throw new DaemonRequestTimeoutError('relaySpawn timed out')
        },
        onList: async () => ({
          daemonInstance: INSTANCE,
          relays: [
            {
              relayId: 'orphan-codex-1',
              chatKey: timeoutChat,
              agent: 'codex-app-server',
              pid: 4242,
              spawnedAtMs: 1,
              attached: false,
              exit: null,
              nextSeq: 0,
              ackedSeq: 0,
              pendingCount: 0
            }
          ]
        }),
        onClose: async (payload) => {
          closed.push(payload)
          return { closed: true }
        }
      })
    )
    let armed = false
    let attempts = 0
    const rig = await createQueuedMessageTestRig({
      sessionId: timeoutChat,
      restartable: true,
      probeOwner: async () => ({ outcome: 'pid-absent' }),
      wrapAdapter: (scripted: StructuredAgentSessionAdapter): StructuredAgentSessionAdapter => ({
        ...scripted,
        acquire: async (input) => {
          if (!armed) {
            return scripted.acquire(input)
          }
          attempts += 1
          pinProviderRelayFront({ chatKey: timeoutChat, spawnToken: input.spawnToken }, INSTANCE)
          try {
            await launchCodex(timeoutChat, input.spawnToken)
          } catch (error) {
            throw codexAcquireFailure(error)
          }
          return scripted.acquire(input)
        }
      })
    })
    try {
      await rig.quitRestartHostProcess()
      armed = true
      attempts = 0
      const startsBefore = rig.starts.mock.calls.length
      const fence = rig.store.getRecord(timeoutChat)!.lease.runtimeFence
      const sent = rig.send('Must not replay.', undefined, { fence })
      expect(await sent.result).toMatchObject({ ok: true })
      await eventually(async () => expect((await rig.submission(sent.id))?.rejection).toBeDefined())
      expect(attempts).toBe(1)
      expect(rig.starts.mock.calls.length).toBe(startsBefore)
      expect(closed).toEqual([{ relayId: 'orphan-codex-1' }])
    } finally {
      clearPins(timeoutChat)
      await rig.dispose()
    }
  })

  it('refuses replay when spawn fence is expired or chat already runs', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-codex-fence-'))
    tempDirs.push(dir)
    const host = await createClosedRelayHost(() => false)
    try {
      const expired = await host.spawn(
        {
          command: '/usr/bin/codex',
          args: [],
          cwd: dir,
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec',
          spawnFence: { instance: INSTANCE, deadlineAtMs: Date.now() - 1 }
        },
        'expired-fence-chat'
      )
      expect(expired).toEqual({ refused: 'unavailable' })
      const wrongInstance = await host.spawn(
        {
          command: '/usr/bin/codex',
          args: [],
          cwd: dir,
          env: {},
          ownerExecutable: '/usr/local/bin/orca-provider-exec',
          spawnFence: { instance: 'other-daemon', deadlineAtMs: Date.now() + 60_000 }
        },
        'wrong-instance-chat'
      )
      expect(wrongInstance).toEqual({ refused: 'unavailable' })
    } finally {
      await host.dispose()
    }
  })

  it('refuses a non-send start and logs the closed no-spawn reason', () => {
    const warn = vi.fn()
    const replay = structuredAgentSessionStartReplay(
      {
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: admission without an account fence only reads logger
        deps: {
          logger: { ...createStructuredAgentSessionLogger(), warn },
          store: { getRecord: () => null }
        } as never
      },
      `${SESSION}-non-send`,
      undefined,
      {
        signal: new AbortController().signal,
        pastCeiling: () => false,
        remainingMs: () => 10_000
      }
    )
    const refused = replay.admission(
      {
        ok: false,
        refusal: {
          code: 'agent_session_operation_invalid',
          message:
            "Orca couldn't start this chat under its background service, so nothing ran. Send again."
        },
        retry: true,
        replayOnce: 'codex-relay-no-spawn',
        replayReason: 'no-control-socket'
      },
      0,
      []
    )
    expect(refused).toMatchObject({ ok: false, retry: false })
    expect(refused).not.toHaveProperty('replayOnce')
    expect(refused).not.toHaveProperty('replayReason')
    expect(warn).toHaveBeenCalledWith(
      'a start answered that it may run once more',
      expect.objectContaining({
        scope: 'start-replay',
        replay: 'codex-relay-no-spawn',
        decision: 'notSendStart',
        noSpawnReason: 'no-control-socket'
      })
    )
  })

  it('returns no-control-socket only when disconnected on the prepared instance', async () => {
    const cases: { chat: string; lastHello: string | null; expected: unknown }[] = [
      {
        chat: 'chat-disconnected-same',
        lastHello: INSTANCE,
        expected: { refused: 'unavailable', noSpawn: 'no-control-socket' }
      },
      {
        chat: 'chat-disconnected-new-gen',
        lastHello: 'daemon-start-2',
        expected: { refused: 'unavailable' }
      },
      { chat: 'chat-disconnected-no-hello', lastHello: null, expected: { refused: 'unavailable' } }
    ]
    for (const c of cases) {
      let spawnCalls = 0
      const channel = new ProviderRelayChannel(
        relayClient({
          instance: () => null,
          connected: () => false,
          lastHelloInstance: () => c.lastHello,
          onSpawn: async () => ((spawnCalls += 1), { refused: 'unavailable' })
        })
      )
      expect(
        await spawnSettlingUnanswered(
          channel,
          c.chat,
          async () => ((spawnCalls += 1), { refused: 'unavailable' }),
          undefined,
          INSTANCE
        ),
        c.chat
      ).toEqual(c.expected)
      expect(spawnCalls, c.chat).toBe(0)
    }

    let currentInstance: string | null = INSTANCE
    let lastHello: string | null = INSTANCE
    const liveChangesGen = new ProviderRelayChannel(
      relayClient({
        instance: () => currentInstance,
        connected: () => currentInstance !== null,
        lastHelloInstance: () => lastHello,
        onSpawn: async () => {
          throw new DaemonRequestNotWrittenError('no-control-socket')
        }
      })
    )
    expect(
      await spawnSettlingUnanswered(
        liveChangesGen,
        'chat-catch-new-gen',
        async () => {
          currentInstance = null
          lastHello = 'daemon-start-2'
          throw new DaemonRequestNotWrittenError('no-control-socket')
        },
        undefined,
        INSTANCE
      )
    ).toEqual({ refused: 'unavailable' })
  })

  it('proves no-control-socket through launchRelayedProviderProcess only when disconnected on the same instance and generation with a valid fence', async () => {
    const cases: {
      name: string
      lastHello: string
      lastGen: number
      fenceOffsetMs?: number
      expectNoSpawn: boolean
    }[] = [
      { name: 'same-instance-same-gen', lastHello: INSTANCE, lastGen: 1, expectNoSpawn: true },
      { name: 'generation-changed', lastHello: INSTANCE, lastGen: 2, expectNoSpawn: false },
      { name: 'instance-changed', lastHello: 'daemon-start-2', lastGen: 1, expectNoSpawn: false },
      {
        name: 'expired-fence',
        lastHello: INSTANCE,
        lastGen: 1,
        fenceOffsetMs: -1,
        expectNoSpawn: false
      }
    ]

    for (const testCase of cases) {
      const sessionId = `${SESSION}-prod-disconnect-${testCase.name}`
      clearPins(sessionId)
      let connected = true
      let lastHello = INSTANCE
      let lastGen = 1
      let spawnCalls = 0
      installRoute(
        relayClient({
          instance: () => (connected ? INSTANCE : null),
          connected: () => connected,
          lastHelloInstance: () => lastHello,
          generation: () => lastGen,
          lastHelloGeneration: () => lastGen,
          failConnect: () => !connected,
          onSpawn: async () => {
            spawnCalls += 1
            return { refused: 'unavailable' }
          }
        })
      )
      pinProviderRelayFront({ chatKey: sessionId, spawnToken: `tok-${testCase.name}` }, INSTANCE)
      const launchPromise = launchCodex(
        sessionId,
        `tok-${testCase.name}`,
        {
          only: 'spawn',
          beforeSpawn: async (spec) => {
            connected = false
            lastHello = testCase.lastHello
            lastGen = testCase.lastGen
            return testCase.fenceOffsetMs === undefined
              ? spec
              : {
                  ...spec,
                  spawnFence: {
                    instance: INSTANCE,
                    deadlineAtMs: Date.now() + testCase.fenceOffsetMs
                  }
                }
          }
        },
        tmpdir()
      )

      if (testCase.expectNoSpawn) {
        const caught = await launchPromise.catch((error: unknown) => error)
        expect(caught, testCase.name).toBeInstanceOf(ProviderRelayFrontMovedError)
        expect(caught, testCase.name).toMatchObject({ noSpawnReason: 'no-control-socket' })
      } else {
        await expect(launchPromise, testCase.name).rejects.toThrow(
          'Terminal service changed during agent startup. Try again.'
        )
      }
      expect(spawnCalls, testCase.name).toBe(0)
    }
  })

  it('keeps the ready spawn boundary yield-free and rechecks cancellation after async disconnect verification', async () => {
    let microtaskRan = false
    let microtaskRanAtSpawn: boolean | null = null
    installRoute(
      relayClient({
        onSpawn: async () => ((microtaskRanAtSpawn = microtaskRan), { refused: 'unavailable' })
      })
    )
    await launchCodex(
      `${SESSION}-no-yield-ready`,
      undefined,
      {
        only: 'spawn',
        assertBeforeSpawn: () => queueMicrotask(() => (microtaskRan = true))
      },
      tmpdir()
    )
    expect(microtaskRanAtSpawn).toBe(false)

    const cancelSession = `${SESSION}-cancel-during-verify`
    clearPins(cancelSession)
    let [connected, spawnCalls, checks] = [true, 0, 0]
    installRoute(
      relayClient({
        instance: () => (connected ? INSTANCE : null),
        connected: () => connected,
        lastHelloInstance: () => INSTANCE,
        generation: () => 1,
        lastHelloGeneration: () => 1,
        failConnect: () => !connected,
        onSpawn: async () => ((spawnCalls += 1), { refused: 'unavailable' })
      })
    )
    pinProviderRelayFront({ chatKey: cancelSession, spawnToken: 'tok-cancel' }, INSTANCE)
    try {
      await expect(
        launchCodex(
          cancelSession,
          'tok-cancel',
          {
            only: 'spawn',
            beforeSpawn: async (spec) => ((connected = false), spec),
            assertBeforeSpawn: () => {
              if ((checks += 1) === 2) {
                throw new Error('cancelled-during-verify')
              }
            }
          },
          tmpdir()
        )
      ).rejects.toThrow('cancelled-during-verify')
      expect([checks, spawnCalls]).toEqual([2, 0])
    } finally {
      clearPins(cancelSession)
    }
  })
})
