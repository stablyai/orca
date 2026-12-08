import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'

const { create, notify } = vi.hoisted(() => ({ create: vi.fn(), notify: vi.fn() }))
vi.mock('./web-runtime-terminal-create-operation', () => ({
  createWebRuntimeSessionTerminalResult: create
}))
vi.mock('./web-runtime-terminal-create-failure-notice', () => ({
  notifyWebRuntimeTerminalCreateFailure: notify
}))
vi.mock('../../hosts/wsl/wsl-host-user-start', () => ({
  startStoppedWslHostForUserAct: async () => true,
  stoppedWslHostMessage: () => ''
}))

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
const listHost = (patch: { stopped?: true } = {}) =>
  setRelayedWslHosts([
    {
      environmentId: relayedId,
      pairedEnvironmentId: 'windows',
      pairedName: 'hostbox',
      label: 'Ubuntu',
      distro: 'Ubuntu',
      relay: 'ready',
      ...patch
    }
  ])
const newTerminal = () =>
  createWebRuntimeSessionTerminalOnHost(
    { environmentId: relayedId, worktreeId: 'repo::/w' },
    { userAct: true }
  )

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'windows' })])
  create.mockReset()
  notify.mockReset()
})

afterEach(() => {
  setRelayedWslHosts([])
})

describe('New Terminal on a paired machine’s relayed WSL host', () => {
  it('says to start a stopped host on its machine, without asking the relay', async () => {
    useAppStore
      .getState()
      .setRuntimeEnvironmentStatus('windows', { status: machineStatus, checkedAt: 1 })
    listHost({ stopped: true })
    const outcome = await newTerminal()
    expect(outcome).toMatchObject({
      status: 'failed',
      message: expect.stringMatching(/Start it in Orca on hostbox/)
    })
    expect(notify).toHaveBeenCalledWith(
      expect.stringMatching(/Start it in Orca on hostbox/),
      expect.anything(),
      true
    )
    expect(create).not.toHaveBeenCalled()
  })

  it('says to reconnect when its machine is offline, though its last list said ready', async () => {
    useAppStore.getState().setRuntimeEnvironmentStatus('windows', { status: null, checkedAt: 1 })
    listHost()
    const outcome = await newTerminal()
    expect(outcome).toMatchObject({
      message: expect.stringMatching(/Orca on hostbox isn’t connected/)
    })
    expect(notify).toHaveBeenCalledOnce()
    expect(create).not.toHaveBeenCalled()
  })

  it('never fails silently when the user asked for it, even before reaching the host', async () => {
    useAppStore
      .getState()
      .setRuntimeEnvironmentStatus('windows', { status: machineStatus, checkedAt: 1 })
    listHost()
    create.mockResolvedValue({ outcome: { status: 'failed', message: 'Not connected.' } })
    await newTerminal()
    // Never sent, so the toast is the reason itself rather than "couldn't confirm".
    expect(notify).toHaveBeenCalledWith('Not connected.', expect.anything(), false)
  })
})
