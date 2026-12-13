// A paired machine's relayed WSL host its machine stopped idle (E9): a person's New Terminal wakes
// it and then opens the terminal; nothing automatic ever reaches it, and a host still listed idle
// after the wake is refused as asleep, never let past its check.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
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
vi.mock('sonner', () => ({ toast: { error: vi.fn() } }))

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
const listIdle = () => setRelayedWslHosts([{ ...host, relay: 'unavailable', idle: true }])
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
  listIdle()
})

afterEach(() => {
  vi.useRealTimers()
  setRelayedWslHosts([])
})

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

  it('never reaches it for an automatic terminal (bootstrap, respawn): refused as asleep', async () => {
    const outcome = await terminal(false)
    expect(rpc).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(outcome).toEqual({ status: 'failed', message: ASLEEP })
  })

  it('refuses it as asleep when its list still says idle after a bounded wait', async () => {
    vi.useFakeTimers()
    // The machine's list never answers: the wait gives up, and the idle verdict still holds.
    relist.mockReturnValue(new Promise(() => {}))
    const pending = terminal(true)
    await vi.advanceTimersByTimeAsync(15_000)
    const outcome = await pending
    expect(rpc).toHaveBeenCalledOnce()
    expect(create).not.toHaveBeenCalled()
    expect(outcome).toEqual({ status: 'failed', message: ASLEEP })
    expect(notify).toHaveBeenCalledWith(ASLEEP, expect.anything())
  })

  it('opens nothing when the wake itself failed, and says it is asleep', async () => {
    rpc.mockRejectedValue(new Error('unreachable'))
    const outcome = await terminal(true)
    expect(relist).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
    expect(outcome).toEqual({ status: 'failed', message: ASLEEP })
  })
})
