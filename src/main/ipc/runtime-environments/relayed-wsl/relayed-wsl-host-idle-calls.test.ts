// E9 safety net: a window call to a relayed WSL host its machine lists idle goes idle-passive
// unless a person asked (`wake`), so a caller that forgot to tag it can't wake the host. The
// machine's side is the real phone gate, fed the request's own tag as its relay reads it.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY } from '../../../../shared/remote-runtime/relay/mobile-desktop-relay-contract'
import { MOBILE_RELAY_HOSTS_LIST_METHOD } from '../../../../shared/remote-runtime/relay/mobile-relay-hosts-contract'
import type { WslOrcadConnection } from '../../../wsl/orcad/wsl-orcad-connection-types'
import type {
  phoneWakeFor,
  WslHostPhoneGate
} from '../../../wsl/host-lifecycle/wsl-host-phone-reach'

const HOST = 'wsl:Ubuntu'
type MachineState = {
  // What the machine lists for its host; null: the list read fails.
  listedIdle: boolean | null
  sent: { method: string; idlePassive: boolean }[]
  // The runtime the host's own answers name.
  hostRuntimeId: string
  gate: WslHostPhoneGate | null
  wakeFor: typeof phoneWakeFor
  // Answer the next call from the machine itself rather than the host.
  machineAnswersNext: boolean
  // The machines paired here.
  paired: string[]
  // The distro itself is stopped (not stopped idle by Orca): nothing runs, nothing may start it.
  distroStopped: boolean
}
const { state } = vi.hoisted(() => {
  const state: MachineState = {
    listedIdle: false,
    sent: [],
    hostRuntimeId: 'wsl-runtime',
    gate: null,
    wakeFor: () => 'never',
    machineAnswersNext: false,
    paired: ['windows'],
    distroStopped: false
  }
  return { state }
})

vi.mock('../status/runtime-environment-contact-loss', () => ({
  clearRuntimeEnvironmentContactLoss: () => {}
}))
vi.mock('../connections/runtime-environment-request-connections', () => ({
  getRuntimeEnvironmentStatusSnapshot: () => ({
    verification: 'verified',
    status: { capabilities: [RUNTIME_CLIENT_RELAY_RUNTIME_CAPABILITY] }
  })
}))
vi.mock('../connections/runtime-environment-relay-link', () => ({ clearRelayDialHolds: () => {} }))
vi.mock('../connectivity/runtime-environment-manual-disconnect', () => ({
  isRuntimeEnvironmentManuallyDisconnected: () => false
}))
vi.mock('../../../../shared/remote-runtime/host-store/runtime-environment-store', () => ({
  resolveEnvironment: async (_path: string, id: string) => ({
    id,
    name: 'Windows',
    pairingRevision: 3,
    runtimeId: 'windows-runtime'
  }),
  listEnvironments: async () => state.paired.map((id) => ({ id, name: 'Windows' }))
}))
vi.mock('../../../../shared/remote-runtime/host-catalog/runtime-environments', async (actual) => ({
  ...(await actual<object>()),
  getPreferredPairedRuntimeConnection: () => ({})
}))
vi.mock('./relayed-wsl-host-connection', () => ({
  beginRelayedWslHostListRead: () => () => {},
  relistRelayedWslHostsOnNextReady: () => {},
  relayedWslHostConnection: () => ({
    request: async (
      method: string,
      _params: unknown,
      _timeoutMs: number,
      _envelope: unknown,
      _signal: unknown,
      options?: { idlePassive?: boolean }
    ) => {
      const machine = { runtimeId: 'windows-runtime' }
      if (method === MOBILE_RELAY_HOSTS_LIST_METHOD) {
        if (state.listedIdle === null) {
          return { id: 'l', ok: false, error: { code: 'timeout', message: 'x' }, _meta: machine }
        }
        const hosts = [
          {
            hostId: 'runtime:wsl%3AUbuntu',
            label: 'Ubuntu',
            relay: state.listedIdle ? 'unavailable' : 'ready',
            wsl: { distro: 'Ubuntu', ...(state.listedIdle ? { idle: true } : {}) }
          }
        ]
        return { id: 'l', ok: true, result: { hosts }, _meta: machine }
      }
      const idlePassive = options?.idlePassive === true
      state.sent.push({ method, idlePassive })
      try {
        // The machine's relay judges the call by its own tag (mobile-desktop-relay.ts).
        await state.gate!.requireRunningWithoutStart(HOST, state.wakeFor(method, idlePassive))
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error)
        return {
          id: 'r',
          ok: false,
          error: { code: 'remote_runtime_unavailable', message },
          _meta: machine
        }
      }
      if (state.machineAnswersNext) {
        state.machineAnswersNext = false
        return { id: 'r', ok: true, result: {}, _meta: machine }
      }
      return { id: 'r', ok: true, result: {}, _meta: { runtimeId: state.hostRuntimeId } }
    }
  })
}))

const { callRelayedWslHost, connectRelayedWslHost } = await import('./relayed-wsl-host-calls')
const { listRelayedWslHosts } = await import('./relayed-wsl-host-list')
const { clearRelayedWslHostRuntimeIdsForTests } = await import('./relayed-wsl-host-runtime-ids')
const { clearRelayedWslHostIdleMarksForTests, isRelayedWslHostListedIdle } =
  await import('./relayed-wsl-host-idle-marks')
const phoneReach = await import('../../../wsl/host-lifecycle/wsl-host-phone-reach')
const { isWslHostIdleStopped, noteWslHostIdleStop, wakeWslHostAfterIdleStop } =
  await import('../../../wsl/host-lifecycle/wsl-host-idle-stop')

const target = { pairedEnvironmentId: 'windows', hostEnvironmentId: HOST }
const bridge: WslOrcadConnection = {
  distro: 'Ubuntu',
  environmentId: HOST,
  localPort: 4000,
  remotePort: 5000,
  fullVersion: '1.0.0',
  pid: 1,
  linuxUser: null,
  defaultLinuxUser: null,
  pairingOffer: '',
  deferredUpdate: null,
  close: async () => {}
}
const wakes = vi.fn()
const list = async (idle: boolean | null) => {
  state.listedIdle = idle
  await listRelayedWslHosts('/tmp', 'windows')
}
const call = (method: string, extra: { wake?: boolean; background?: boolean } = {}) =>
  callRelayedWslHost('/tmp', target, { method, ...extra })

beforeEach(async () => {
  clearRelayedWslHostRuntimeIdsForTests()
  clearRelayedWslHostIdleMarksForTests()
  state.sent.length = 0
  state.hostRuntimeId = 'wsl-runtime'
  state.machineAnswersNext = false
  state.paired = ['windows']
  state.distroStopped = false
  // Each case starts with the host awake, whatever the last one left.
  if (isWslHostIdleStopped(HOST)) {
    await wakeWslHostAfterIdleStop(HOST, async () => {})
  }
  state.wakeFor = phoneReach.phoneWakeFor
  wakes.mockReset()
  state.gate = new phoneReach.WslHostPhoneGate({
    statuses: () => [],
    records: () => [{ environmentId: HOST, distro: 'Ubuntu' }],
    connector: {
      get: () => (isWslHostIdleStopped(HOST) || state.distroStopped ? null : bridge),
      reachability: async () => (state.distroStopped ? 'stopped' : 'available')
    },
    isEnabled: () => true,
    hasServerFiles: () => true,
    wakeIdleStopped: async (environmentId) => {
      wakes(environmentId)
      await wakeWslHostAfterIdleStop(environmentId, async () => {})
      return true
    }
  })
  // Awake, with its runtime learned from one answer.
  await list(false)
  await call('status.get')
  state.sent.length = 0
})

describe('a window call to a relayed WSL host its machine lists idle', () => {
  it('never wakes it when its caller forgot to tag it; a person’s call (wake) does', async () => {
    noteWslHostIdleStop(HOST)
    await list(true)
    const forgotten = await call('repo.list')
    expect(forgotten).toMatchObject({ ok: false, error: { code: 'remote_runtime_unavailable' } })
    expect(wakes).not.toHaveBeenCalled()

    await expect(call('repo.list', { wake: true })).resolves.toMatchObject({ ok: true })
    expect(wakes).toHaveBeenCalledOnce()
    expect(state.sent).toEqual([
      { method: 'repo.list', idlePassive: true },
      { method: 'repo.list', idlePassive: false }
    ])
  })

  it('wakes it for a person’s Connect', async () => {
    await list(true)
    noteWslHostIdleStop(HOST)
    expect((await connectRelayedWslHost('/tmp', target)).ok).toBe(true)
    expect(wakes).toHaveBeenCalledExactlyOnceWith(HOST)
    // A call first: any machine wakes for it; the status read then reaches a running host.
    expect(state.sent).toEqual([
      { method: 'ui.get', idlePassive: false },
      { method: 'status.get', idlePassive: false }
    ])
  })

  it('wakes it for a second Connect within 15 minutes of a status read’s wake', async () => {
    noteWslHostIdleStop(HOST)
    await list(true)
    // A status read woke it, using up its machine's status allowance for 15 minutes.
    expect((await call('status.get', { wake: true })).ok).toBe(true)
    noteWslHostIdleStop(HOST)
    await list(true)
    expect((await connectRelayedWslHost('/tmp', target)).ok).toBe(true)
    expect(wakes).toHaveBeenCalledTimes(2)
  })

  it('wakes it for a person’s status read, and for a second within 15 minutes, as a drop’s probe', async () => {
    for (const drop of [1, 2]) {
      noteWslHostIdleStop(HOST)
      await list(true)
      state.sent.length = 0
      expect((await call('status.get', { wake: true })).ok, `drop ${drop}`).toBe(true)
      // A call first, which the machine wakes for any time; the status read then finds it running.
      expect(state.sent).toEqual([
        { method: 'ui.get', idlePassive: false },
        { method: 'status.get', idlePassive: false }
      ])
    }
    expect(wakes).toHaveBeenCalledTimes(2)
  })

  it('never sends a call first, or wakes it, for a status read nobody asked for, or a poll', async () => {
    noteWslHostIdleStop(HOST)
    await list(true)
    state.sent.length = 0
    await call('status.get')
    await call('status.get', { background: true })
    // A poll's own tag wins over a wake it carries too.
    await call('status.get', { background: true, wake: true })
    expect(state.sent.map(({ method }) => method)).not.toContain('ui.get')
    expect(wakes).not.toHaveBeenCalled()
  })

  it('sends no call first for a person’s status read of a host not listed idle', async () => {
    await list(false)
    state.sent.length = 0
    expect((await call('status.get', { wake: true })).ok).toBe(true)
    expect(state.sent.map(({ method }) => method)).toEqual(['status.get'])
  })

  it('never starts a distro that is itself stopped on a Connect', async () => {
    state.distroStopped = true
    const answer = await connectRelayedWslHost('/tmp', target)
    expect(answer).toMatchObject({ ok: false, error: { code: 'remote_runtime_unavailable' } })
    expect(wakes).not.toHaveBeenCalled()
  })

  it('tags nothing new on a host listed awake, and keeps an explicit poll tagged', async () => {
    await call('repo.list')
    await call('repo.list', { background: true })
    expect(state.sent.map((sent) => sent.idlePassive)).toEqual([false, true])
  })
})

describe('the idle mark', () => {
  it('clears only on an ok answer from the host’s own known runtime', async () => {
    await list(true)
    // The machine answering itself (a page it hosts) proves nothing about the host.
    state.machineAnswersNext = true
    await call('repo.list')
    expect(isRelayedWslHostListedIdle(target)).toBe(true)
    // A runtime other than the one it last answered with: wait for the next list instead.
    state.hostRuntimeId = 'wsl-runtime-2'
    await call('repo.list')
    expect(isRelayedWslHostListedIdle(target)).toBe(true)
    // The runtime it last answered with: it runs, and its next call counts as use again.
    await call('repo.list')
    expect(isRelayedWslHostListedIdle(target)).toBe(false)
    await call('repo.list')
    expect(state.sent.map((sent) => sent.idlePassive)).toEqual([true, true, true, false])
  })

  it('follows each list answer, and survives a failed list read', async () => {
    await list(true)
    await list(null)
    expect(isRelayedWslHostListedIdle(target)).toBe(true)
    await list(false)
    expect(isRelayedWslHostListedIdle(target)).toBe(false)
  })

  it('forgets the marks of a machine no longer paired', async () => {
    await list(true)
    state.paired = []
    await listRelayedWslHosts('/tmp')
    expect(isRelayedWslHostListedIdle(target)).toBe(false)
  })
})
