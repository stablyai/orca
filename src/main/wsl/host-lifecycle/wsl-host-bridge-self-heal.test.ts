// #78581: missing loopback bridges recover via E9-safe no-boot reconnects without booting stopped distros.
import { describe, expect, it, vi } from 'vitest'
import { noteWslHostIdleStop } from './wsl-host-idle-stop'
import { ensureWslHostForRuntimeCall, type WslHostRuntimeCallPort } from './wsl-host-runtime-call'
import {
  createWslHostRelayReconnector,
  phoneWakeFor,
  WslHostPhoneGate
} from './wsl-host-phone-reach'
import type { WslOrcadConnection } from '../orcad/wsl-orcad-connection-types'

vi.mock('../../ipc/runtime-environments/status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))

// oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: tests only inspect bridge presence.
const BRIDGE = {} as WslOrcadConnection

let next = 0

function runtimePort(overrides: {
  reachability?: 'available' | 'unreachable' | 'stopped' | 'unavailable'
  isVisible?: boolean
  background?: boolean
  connectOnLaunch?: boolean
  deferredUpdate?: boolean
  requireInstalled?: boolean
  removing?: boolean
  distroId?: string
  readDistroId?: () => Promise<string | null>
  latestRecord?: () => Promise<{ connectOnLaunch?: boolean; distroId?: string } | null>
}) {
  const environmentId = `wsl-self-heal-${++next}`
  const connect = vi.fn(async () => BRIDGE)
  const reachability = vi.fn(async () => overrides.reachability ?? 'unreachable')
  const removing = overrides.removing ? new Set([environmentId]) : new Set<string>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only the fields ensureWslHostForRuntimeCall reads.
  const port = {
    record: {
      environmentId,
      distro: 'Ubuntu',
      ...(overrides.connectOnLaunch !== undefined
        ? { connectOnLaunch: overrides.connectOnLaunch }
        : {}),
      ...(overrides.distroId ? { distroId: overrides.distroId } : {})
    },
    connector: { get: () => null, reachability, isSettling: () => false, connect },
    deps: {
      isEnabled: () => true,
      hasServerFiles: () => true,
      userDataPath: () => '/tmp',
      deferUntilRunning: () => {},
      ...(overrides.readDistroId ? { readDistroId: overrides.readDistroId } : {})
    },
    removing,
    parked: new Set<string>(),
    isVisible: () => overrides.isVisible ?? false,
    readyGeneration: () => 1,
    retireConnectionChange: () => {},
    publishStopped: vi.fn(),
    publishReady: vi.fn(),
    retry: async () => {},
    background: overrides.background ?? false,
    deferredUpdate: () => overrides.deferredUpdate ?? false,
    ...(overrides.requireInstalled !== undefined
      ? { requireInstalled: overrides.requireInstalled }
      : {}),
    ...(overrides.latestRecord
      ? {
          latestRecord: async () => {
            const latest = await overrides.latestRecord!()
            return latest ? { environmentId, distro: 'Ubuntu', ...latest } : null
          }
        }
      : {})
  } as unknown as WslHostRuntimeCallPort
  return { environmentId, port, connect, removing }
}

describe('ensureWslHostForRuntimeCall non-visible no-boot reconnect (#78581)', () => {
  it('reattaches a confirmed-running non-visible host for a foreground call without fresh-installing', async () => {
    const { environmentId, port, connect } = runtimePort({
      isVisible: false,
      background: false,
      reachability: 'unreachable'
    })
    await ensureWslHostForRuntimeCall(environmentId, port)
    expect(connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', {
      noBoot: true,
      background: true,
      requireInstalled: true
    })
  })

  it('retries a relay-parked non-visible host when the distro starts again', async () => {
    let deferredCallback: (() => unknown) | undefined
    const retry = vi.fn(async () => {})
    const { environmentId, port } = runtimePort({
      isVisible: false,
      background: false,
      reachability: 'stopped'
    })
    port.deps.deferUntilRunning = (_distro, _key, cb) => {
      deferredCallback = cb
      return () => {}
    }
    port.retry = retry
    await expect(ensureWslHostForRuntimeCall(environmentId, port)).rejects.toThrow()
    expect(deferredCallback).toBeDefined()
    deferredCallback?.()
    await vi.waitFor(() => {
      expect(retry).toHaveBeenCalledTimes(1)
    })
  })

  it.each([
    ['background poll', { background: true }],
    ['connectOnLaunch false', { connectOnLaunch: false }],
    ['deferredUpdate', { deferredUpdate: true }],
    ['stopped distro', { reachability: 'stopped' as const }],
    ['unavailable running read', { reachability: 'unavailable' as const }],
    ['post-await opt-out', { latestRecord: async () => ({ connectOnLaunch: false }) }],
    ['mismatched distroId', { distroId: 'guid-expected', readDistroId: async () => 'guid-other' }]
  ])('still refuses %s when not visible without calling connect', async (_name, overrides) => {
    const { environmentId, port, connect } = runtimePort({ isVisible: false, ...overrides })
    await expect(ensureWslHostForRuntimeCall(environmentId, port)).rejects.toThrow()
    expect(connect).not.toHaveBeenCalled()
  })

  it('enforces requireInstalled, distroId, and post-await removal checks when visible relay recovery runs', async () => {
    const ok = runtimePort({
      isVisible: true,
      requireInstalled: true,
      distroId: 'guid-expected',
      readDistroId: async () => 'guid-expected'
    })
    await ensureWslHostForRuntimeCall(ok.environmentId, ok.port)
    expect(ok.connect).toHaveBeenCalledExactlyOnceWith('Ubuntu', {
      noBoot: true,
      background: true,
      requireInstalled: true
    })

    const mismatch = runtimePort({
      isVisible: true,
      requireInstalled: true,
      distroId: 'guid-expected',
      readDistroId: async () => 'guid-other'
    })
    await expect(
      ensureWslHostForRuntimeCall(mismatch.environmentId, mismatch.port)
    ).rejects.toThrow()
    expect(mismatch.connect).not.toHaveBeenCalled()

    const removingMidRead = runtimePort({
      isVisible: true,
      requireInstalled: true,
      distroId: 'guid-expected'
    })
    removingMidRead.port.deps.readDistroId = async () => {
      removingMidRead.removing.add(removingMidRead.environmentId)
      return 'guid-expected'
    }
    await expect(
      ensureWslHostForRuntimeCall(removingMidRead.environmentId, removingMidRead.port)
    ).rejects.toThrow()
    expect(removingMidRead.connect).not.toHaveBeenCalled()

    const mutatedId = runtimePort({
      isVisible: true,
      requireInstalled: true,
      distroId: 'guid-expected',
      readDistroId: async () => 'guid-expected'
    })
    let reads = 0
    mutatedId.port.latestRecord = async () => ({
      environmentId: mutatedId.environmentId,
      distro: 'Ubuntu',
      localPort: 6801,
      remotePort: 6800,
      kind: 'wsl',
      createdAt: 1,
      distroId: ++reads === 1 ? 'guid-expected' : 'guid-replaced'
    })
    await expect(
      ensureWslHostForRuntimeCall(mutatedId.environmentId, mutatedId.port)
    ).rejects.toThrow()
    expect(mutatedId.connect).not.toHaveBeenCalled()
  })
})

describe('WslHostPhoneGate cooldown-gated relay reconnect (#78581)', () => {
  it('reconnects a running host on a foreground computer call when no bridge exists', async () => {
    const environmentId = `wsl-relay-${++next}`
    let bridge: WslOrcadConnection | null = null
    const ensureForRuntimeCall = vi.fn(async () => {
      bridge = BRIDGE
    })
    const reconnectIfRunning = createWslHostRelayReconnector({
      connector: {
        get: () => bridge,
        reachability: async () => (bridge ? 'available' : 'unreachable')
      },
      statuses: () => [],
      records: () => [{ environmentId, distro: 'Ubuntu' }],
      ensureForRuntimeCall
    })
    const gate = new WslHostPhoneGate({
      statuses: () => [],
      records: () => [{ environmentId, distro: 'Ubuntu' }],
      connector: {
        get: () => bridge,
        reachability: async () => (bridge ? 'available' : 'unreachable')
      },
      isEnabled: () => true,
      hasServerFiles: () => true,
      reconnectIfRunning
    })

    await expect(
      gate.requireRunningWithoutStart(environmentId, phoneWakeFor('bot.list'), 'computer')
    ).resolves.toBeUndefined()
    expect(ensureForRuntimeCall).toHaveBeenCalledExactlyOnceWith(environmentId)
  })

  it.each<
    [
      string,
      ReturnType<typeof phoneWakeFor>,
      { connectOnLaunch?: boolean; deferredUpdate?: boolean }
    ]
  >([
    ['background poll', phoneWakeFor('repo.list', true), {}],
    ['following stream', phoneWakeFor('agentSession.subscribeStatus'), {}],
    ['grant resync', phoneWakeFor(undefined), {}],
    ['connectOnLaunch false', phoneWakeFor('bot.list'), { connectOnLaunch: false }],
    ['deferredUpdate', phoneWakeFor('bot.list'), { deferredUpdate: true }]
  ])('never calls reconnectIfRunning for %s', async (_name, wake, opts) => {
    const environmentId = `wsl-relay-${++next}`
    const reconnectIfRunning = vi.fn(async () => 'available' as const)
    const gate = new WslHostPhoneGate({
      statuses: () =>
        opts.deferredUpdate
          ? [
              {
                environmentId,
                state: 'failed',
                deferredUpdate: { candidateVersion: '2', code: 'x', reason: 'y', forceable: true }
              }
            ]
          : [],
      records: () => [
        {
          environmentId,
          distro: 'Ubuntu',
          ...(opts.connectOnLaunch !== undefined ? { connectOnLaunch: opts.connectOnLaunch } : {})
        }
      ],
      connector: { get: () => null, reachability: async () => 'unreachable' },
      isEnabled: () => true,
      hasServerFiles: () => true,
      reconnectIfRunning
    })
    await expect(gate.requireRunningWithoutStart(environmentId, wake, 'computer')).rejects.toThrow()
    expect(reconnectIfRunning).not.toHaveBeenCalled()
  })

  it('never calls reconnectIfRunning when idle-stopped', async () => {
    const environmentId = `wsl-relay-idle-${++next}`
    noteWslHostIdleStop(environmentId)
    const reconnectIfRunning = vi.fn(async () => 'available' as const)
    const gate = new WslHostPhoneGate({
      statuses: () => [],
      records: () => [{ environmentId, distro: 'Ubuntu' }],
      connector: { get: () => null, reachability: async () => 'unreachable' },
      isEnabled: () => true,
      hasServerFiles: () => true,
      wakeIdleStopped: async () => false,
      reconnectIfRunning
    })
    await expect(
      gate.requireRunningWithoutStart(environmentId, phoneWakeFor('bot.list'), 'computer')
    ).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
    expect(reconnectIfRunning).not.toHaveBeenCalled()
  })

  it('retries after cooldown when reconnectIfRunning returned stopped and keeps cooldown on empty records', async () => {
    const stopId = `wsl-relay-stop-${++next}`
    let now = 1_000
    const stoppedReconnect = vi
      .fn<() => Promise<'stopped' | 'available'>>()
      .mockResolvedValueOnce('stopped')
      .mockResolvedValueOnce('available')
    let records: { environmentId: string; distro: string }[] = [
      { environmentId: stopId, distro: 'Ubuntu' }
    ]
    const stopGate = new WslHostPhoneGate({
      statuses: () => [],
      records: () => records,
      connector: { get: () => null, reachability: async () => 'unreachable' },
      isEnabled: () => true,
      hasServerFiles: () => true,
      reconnectIfRunning: stoppedReconnect,
      now: () => now
    })
    await expect(
      stopGate.requireRunningWithoutStart(stopId, phoneWakeFor('bot.list'), 'computer')
    ).rejects.toThrow(/stopped/)
    records = []
    await stopGate.reachAll()
    records = [{ environmentId: stopId, distro: 'Ubuntu' }]
    await expect(
      stopGate.requireRunningWithoutStart(stopId, phoneWakeFor('bot.list'), 'computer')
    ).rejects.toThrow(/isn’t available/)
    expect(stoppedReconnect).toHaveBeenCalledTimes(1)

    now += 31_000
    await expect(
      stopGate.requireRunningWithoutStart(stopId, phoneWakeFor('bot.list'), 'computer')
    ).resolves.toBeUndefined()
    expect(stoppedReconnect).toHaveBeenCalledTimes(2)

    const delegateId = `wsl-relay-delegate-${++next}`
    const ensureForRuntimeCall = vi.fn(async () => {})
    const reconnector = createWslHostRelayReconnector({
      connector: { get: () => null, reachability: async () => 'stopped' },
      statuses: () => [],
      records: () => [{ environmentId: delegateId, distro: 'Ubuntu' }],
      ensureForRuntimeCall
    })
    expect(await reconnector(delegateId)).toBe('stopped')
    expect(ensureForRuntimeCall).toHaveBeenCalledExactlyOnceWith(delegateId)

    let markStarted!: () => void
    const started = new Promise<void>((resolve) => {
      markStarted = resolve
    })
    let release!: () => void
    const failingReconnect = vi
      .fn<() => Promise<'unavailable'>>()
      .mockImplementationOnce(() => {
        markStarted()
        return new Promise<'unavailable'>((_resolve, reject) => {
          release = () => reject(new Error('raw internal failure'))
        })
      })
      .mockRejectedValueOnce(new Error('raw internal failure 2'))
    const failId = `wsl-relay-cool-${++next}`
    const coolGate = new WslHostPhoneGate({
      statuses: () => [],
      records: () => [{ environmentId: failId, distro: 'Ubuntu' }],
      connector: { get: () => null, reachability: async () => 'unreachable' },
      isEnabled: () => true,
      hasServerFiles: () => true,
      reconnectIfRunning: failingReconnect,
      now: () => now
    })
    const first = coolGate.requireRunningWithoutStart(failId, phoneWakeFor('bot.list'), 'computer')
    const second = coolGate.requireRunningWithoutStart(failId, phoneWakeFor('bot.list'), 'computer')
    await started
    release()
    await expect(first).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
    await expect(second).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
    expect(failingReconnect).toHaveBeenCalledTimes(1)

    now += 10_000
    await expect(
      coolGate.requireRunningWithoutStart(failId, phoneWakeFor('bot.list'), 'computer')
    ).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
    expect(failingReconnect).toHaveBeenCalledTimes(1)

    now += 25_000
    await expect(
      coolGate.requireRunningWithoutStart(failId, phoneWakeFor('bot.list'), 'computer')
    ).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
    expect(failingReconnect).toHaveBeenCalledTimes(2)
  })

  it('does not start a cooldown on early bailout or leak unavailable when bridge stays absent', async () => {
    const id = `wsl-relay-skip-${++next}`
    let now = 1_000
    let deferred = true
    const ensureForRuntimeCall = vi.fn(async () => {})
    const reconnector = createWslHostRelayReconnector({
      connector: { get: () => null, reachability: async () => 'unreachable' },
      statuses: () =>
        deferred
          ? [
              {
                environmentId: id,
                state: 'failed',
                deferredUpdate: { candidateVersion: '2', code: 'x', reason: 'y', forceable: true }
              }
            ]
          : [],
      records: () => [{ environmentId: id, distro: 'Ubuntu' }],
      ensureForRuntimeCall
    })
    expect(await reconnector(id)).toBe('skipped')
    expect(ensureForRuntimeCall).not.toHaveBeenCalled()
    deferred = false
    expect(await reconnector(id)).toBe('unavailable')
    expect(ensureForRuntimeCall).toHaveBeenCalledExactlyOnceWith(id)

    const skipId = `wsl-relay-nocool-${++next}`
    const reconnectIfRunning = vi
      .fn<() => Promise<'available' | 'stopped' | 'unavailable' | 'skipped'>>()
      .mockResolvedValueOnce('skipped')
      .mockResolvedValueOnce('available')
    const gate = new WslHostPhoneGate({
      statuses: () => [],
      records: () => [{ environmentId: skipId, distro: 'Ubuntu' }],
      connector: { get: () => null, reachability: async () => 'unreachable' },
      isEnabled: () => true,
      hasServerFiles: () => true,
      reconnectIfRunning,
      now: () => now
    })
    await expect(
      gate.requireRunningWithoutStart(skipId, phoneWakeFor('bot.list'), 'computer')
    ).rejects.toMatchObject({ code: 'remote_runtime_unavailable' })
    now += 1_000
    await expect(
      gate.requireRunningWithoutStart(skipId, phoneWakeFor('bot.list'), 'computer')
    ).resolves.toBeUndefined()
    expect(reconnectIfRunning).toHaveBeenCalledTimes(2)
  })

  it('allows cooldown-gated reconnect for distro-stopped status without a confirmed stop', async () => {
    const environmentId = `wsl-relay-stale-stop-${++next}`
    let now = 1_000
    const reconnectIfRunning = vi.fn(async () => 'available' as const)
    const gate = new WslHostPhoneGate({
      statuses: () => [{ environmentId, state: 'distro-stopped' }],
      records: () => [{ environmentId, distro: 'Ubuntu' }],
      connector: { get: () => null, reachability: async () => 'unreachable' },
      isEnabled: () => true,
      hasServerFiles: () => true,
      reconnectIfRunning,
      now: () => now
    })
    await expect(
      gate.requireRunningWithoutStart(environmentId, phoneWakeFor('bot.list'), 'computer')
    ).resolves.toBeUndefined()
    expect(reconnectIfRunning).toHaveBeenCalledExactlyOnceWith(environmentId)
  })

  it('skips cooldown when relay preflight reachability is unavailable', async () => {
    const id = `wsl-relay-preflight-${++next}`
    let now = 1_000
    let reachability: 'unavailable' | 'unreachable' | 'available' = 'unavailable'
    let bridge: WslOrcadConnection | null = null
    const ensureForRuntimeCall = vi.fn(async () => {
      bridge = BRIDGE
      reachability = 'available'
    })
    const reconnector = createWslHostRelayReconnector({
      connector: { get: () => bridge, reachability: async () => reachability },
      statuses: () => [],
      records: () => [{ environmentId: id, distro: 'Ubuntu' }],
      ensureForRuntimeCall
    })
    const gate = new WslHostPhoneGate({
      statuses: () => [],
      records: () => [{ environmentId: id, distro: 'Ubuntu' }],
      connector: { get: () => bridge, reachability: async () => reachability },
      isEnabled: () => true,
      hasServerFiles: () => true,
      reconnectIfRunning: reconnector,
      now: () => now
    })
    await expect(
      gate.requireRunningWithoutStart(id, phoneWakeFor('bot.list'), 'computer')
    ).rejects.toThrow()
    expect(ensureForRuntimeCall).not.toHaveBeenCalled()
    reachability = 'unreachable'
    now += 1_000
    await expect(
      gate.requireRunningWithoutStart(id, phoneWakeFor('bot.list'), 'computer')
    ).resolves.toBeUndefined()
    expect(ensureForRuntimeCall).toHaveBeenCalledExactlyOnceWith(id)
  })

  it('rechecks idle-stop after guarded awaits and protects desktop parked retry from relay overwrite', async () => {
    const idlePort = runtimePort({
      isVisible: false,
      background: false,
      distroId: 'guid-expected'
    })
    idlePort.port.deps.readDistroId = async () => {
      noteWslHostIdleStop(idlePort.environmentId)
      return 'guid-expected'
    }
    await expect(
      ensureWslHostForRuntimeCall(idlePort.environmentId, idlePort.port)
    ).rejects.toMatchObject({ code: 'runtime_idle_stopped' })
    expect(idlePort.connect).not.toHaveBeenCalled()

    const callbacks: (() => unknown)[] = []
    const desktopPort = runtimePort({ isVisible: true, reachability: 'stopped' })
    desktopPort.port.deps.deferUntilRunning = (_distro, _key, cb) => {
      callbacks.push(cb)
      return () => {}
    }
    await expect(
      ensureWslHostForRuntimeCall(desktopPort.environmentId, desktopPort.port)
    ).rejects.toThrow()
    expect(callbacks).toHaveLength(1)

    const relayPort = runtimePort({
      isVisible: true,
      requireInstalled: true,
      reachability: 'stopped'
    })
    relayPort.port.parked = desktopPort.port.parked
    if (relayPort.port.record) {
      relayPort.port.record.environmentId = desktopPort.environmentId
    }
    relayPort.port.deps.deferUntilRunning = desktopPort.port.deps.deferUntilRunning
    await expect(
      ensureWslHostForRuntimeCall(desktopPort.environmentId, relayPort.port)
    ).rejects.toThrow()
    expect(callbacks).toHaveLength(1)
  })
})
