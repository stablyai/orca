// A paired machine's relayed WSL host its machine stopped idle (E9): a person's New Terminal wakes
// it and then opens the terminal; nothing automatic ever reaches it, and a host still listed idle
// after the wake is refused as asleep, never let past its check.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type { RuntimeHostStatusSnapshot } from '../../../../../shared/remote-runtime/host-status/runtime-host-status'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

const { create, notify, rpc, relist } = vi.hoisted(() => ({
  create: vi.fn(),
  notify: vi.fn(),
  rpc: vi.fn(),
  relist: vi.fn()
}))
vi.mock('./web-runtime-terminal-create-operation', () => ({
  createWebRuntimeSessionTerminalResult: create
}))
vi.mock('./web-runtime-terminal-create-failure-notice', () => ({
  notifyWebRuntimeTerminalCreateFailure: notify
}))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
vi.mock('@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog', () => ({
  refreshRelayedWslHostsFresh: relist,
  relistRelayedWslHostAfterRefusal: () => null
}))
const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError, warning: vi.fn(), info: vi.fn() } }))

const { createWebRuntimeSessionTerminalOnHost } = await import('./web-runtime-terminal-creation')

const relayedId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl-ubuntu'
})
const machineStatus: RuntimeStatus = {
  runtimeId: 'windows-runtime',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0
}
const host: RelayedWslHostView = {
  environmentId: relayedId,
  pairedEnvironmentId: 'windows',
  pairedName: 'hostbox',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready'
}
// As its machine lists a host it stopped idle: unrelayable until woken.
const listIdle = (patch: Partial<RelayedWslHostView> = {}) =>
  setRelayedWslHosts([{ ...host, relay: 'unavailable', idle: true, ...patch }])
const listAwake = () => setRelayedWslHosts([host])
const ASLEEP = 'Ubuntu on hostbox is asleep. Wake it to continue.'
const terminal = (userAct: boolean) =>
  createWebRuntimeSessionTerminalOnHost(
    { environmentId: relayedId, worktreeId: 'repo::/w' },
    { userAct }
  )

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'windows' })])
  useAppStore
    .getState()
    .setRuntimeEnvironmentStatus('windows', { status: machineStatus, checkedAt: 1 })
  create.mockReset()
  create.mockResolvedValue({ outcome: { status: 'created' }, hostTabId: null })
  notify.mockReset()
  rpc.mockReset()
  rpc.mockResolvedValue({})
  relist.mockReset()
  toastError.mockReset()
  listIdle()
})

afterEach(() => {
  vi.useRealTimers()
  setRelayedWslHosts([])
})

// Lets a wait inside the act run to its end under fake timers.
async function settle<T>(pending: Promise<T>): Promise<T> {
  let done = false
  void pending.finally(() => {
    done = true
  })
  for (let step = 0; step < 40 && !done; step += 1) {
    await vi.advanceTimersByTimeAsync(1_000)
  }
  return await pending
}

describe('a terminal on a relayed WSL host its machine stopped idle', () => {
  it('wakes it for a person’s New Terminal, then opens the terminal once the list says awake', async () => {
    relist.mockImplementation(async () => listAwake())
    const outcome = await terminal(true)
    expect(rpc).toHaveBeenCalledOnce()
    expect(rpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: relayedId },
      'ui.get',
      undefined,
      expect.objectContaining({ wake: true })
    )
    expect(relist).toHaveBeenCalledWith('windows')
    expect(create).toHaveBeenCalledOnce()
    expect(outcome).toMatchObject({ status: 'created' })
  })

  it('keeps reading the list until its machine relays to the woken host again', async () => {
    vi.useFakeTimers()
    // First the machine lists it awake but not yet relayable (its socket to the host reconnects).
    relist
      .mockImplementationOnce(async () => listIdle({ idle: undefined, relay: 'unavailable' }))
      .mockImplementation(async () => listAwake())
    const outcome = await settle(terminal(true))
    expect(relist).toHaveBeenCalledTimes(2)
    expect(create).toHaveBeenCalledOnce()
    expect(outcome).toMatchObject({ status: 'created' })
  })

  it.each([
    ['listed idle but unrelayable', { relay: 'unavailable' as const }],
    ['listed idle with its relay ready', { relay: 'ready' as const }]
  ])('never reaches it for an automatic terminal (%s): refused as asleep', async (_case, patch) => {
    listIdle(patch)
    const outcome = await terminal(false)
    expect(rpc).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(outcome).toEqual({ status: 'failed', message: ASLEEP })
  })

  it.each([
    ['stopped', { idle: undefined, stopped: true as const }],
    ['needing an update', { idle: undefined, needsUpdate: true as const }]
  ])('stops reading the list once the woken host is listed %s', async (_case, patch) => {
    vi.useFakeTimers()
    relist.mockImplementation(async () => listIdle(patch))
    const outcome = await settle(terminal(true))
    // One read says more reads won't help; the act's own check refuses it at once.
    expect(relist).toHaveBeenCalledOnce()
    expect(create).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({ status: 'failed' })
  })

  it('stops reading the list once its machine drops off', async () => {
    vi.useFakeTimers()
    relist.mockImplementation(async () => {
      listIdle({ idle: undefined })
      useAppStore.getState().setRuntimeEnvironmentStatus('windows', { status: null, checkedAt: 2 })
    })
    const outcome = await settle(terminal(true))
    expect(relist).toHaveBeenCalledOnce()
    expect(outcome).toMatchObject({
      status: 'failed',
      message: expect.stringMatching(/Quibo on hostbox isn’t connected/)
    })
  })

  it.each([
    ['checking', { verification: 'checking', transport: 'connecting' }],
    ['transport-connecting', { verification: 'unavailable', transport: 'connecting' }]
  ] as const)(
    'keeps reading the list while its machine is still %s, then opens the terminal',
    async (_reason, machine) => {
      vi.useFakeTimers()
      const setMachine = (checkedAt: number, patch: Partial<RuntimeHostStatusSnapshot>) => {
        const snapshot: RuntimeHostStatusSnapshot = {
          environmentId: 'windows',
          pairingRevision: 1,
          sequence: checkedAt,
          checkedAt,
          status: null,
          verification: 'verified',
          transport: 'ready',
          ...patch
        }
        useAppStore
          .getState()
          .setRuntimeEnvironmentStatus('windows', { status: snapshot.status, checkedAt, snapshot })
      }
      relist
        .mockImplementationOnce(async () => {
          // A check in flight on its machine is not a drop: the poll keeps going.
          listIdle({ idle: undefined })
          setMachine(2, machine)
        })
        .mockImplementation(async () => {
          setMachine(3, { status: machineStatus })
          listAwake()
        })
      const outcome = await settle(terminal(true))
      expect(relist.mock.calls.length).toBeGreaterThan(1)
      expect(create).toHaveBeenCalledOnce()
      expect(outcome).toMatchObject({ status: 'created' })
    }
  )

  it('refuses it as asleep when its list still says idle after a bounded wait', async () => {
    vi.useFakeTimers()
    // The machine's list never answers: the wait gives up, and the idle verdict still holds.
    relist.mockReturnValue(new Promise(() => {}))
    const outcome = await settle(terminal(true))
    expect(rpc).toHaveBeenCalledOnce()
    expect(create).not.toHaveBeenCalled()
    expect(outcome).toEqual({ status: 'failed', message: ASLEEP })
    expect(notify).toHaveBeenCalledWith(ASLEEP, expect.anything())
  })

  it('opens nothing when the wake failed, and says so once', async () => {
    rpc.mockRejectedValue(new Error('unreachable'))
    const outcome = await terminal(true)
    const failed = 'Couldn’t wake Ubuntu on hostbox. Check it in Quibo on hostbox.'
    expect(relist).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(outcome).toEqual({ status: 'failed', message: failed })
    expect(notify).toHaveBeenCalledOnce()
    expect(toastError).not.toHaveBeenCalled()
  })

  it('wakes nothing while its machine is offline, though its last list said idle', async () => {
    useAppStore.getState().setRuntimeEnvironmentStatus('windows', { status: null, checkedAt: 1 })
    const outcome = await terminal(true)
    expect(rpc).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({
      status: 'failed',
      message: expect.stringMatching(/Quibo on hostbox isn’t connected/)
    })
  })

  it('wakes nothing that needs an update before it can be opened from here', async () => {
    listIdle({ needsUpdate: true })
    const outcome = await terminal(true)
    expect(rpc).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(outcome).toMatchObject({
      status: 'failed',
      message: expect.stringMatching(/Update Quibo/)
    })
  })
})
