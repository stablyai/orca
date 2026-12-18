// An agent launch on a relayed WSL host its machine stopped idle is refused without waking it (an
// automatic launch reaches this too, E9); the refusal offers the person a Wake that does.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { ExecutionHostPlatformFact } from '@/runtime/hosts/platform/execution-host-platform-fact'
import { useAppStore } from '@/store'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'

const { toastError, rpc } = vi.hoisted(() => ({ toastError: vi.fn(), rpc: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError } }))
vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({ callRuntimeRpc: rpc }))
vi.mock('@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-catalog', () => ({
  refreshRelayedWslHostsFresh: async () => []
}))

const { refuseUnavailableAgentTabLaunch } = await import('./launch-agent-tab-refusal')

const relayedId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl-ubuntu'
})
const ASLEEP = 'Ubuntu on hostbox is asleep. Wake it to continue.'
const asleep: Extract<ExecutionHostPlatformFact, { kind: 'withheld' }> = {
  kind: 'withheld',
  reason: ASLEEP,
  recoveryMessage: ASLEEP,
  recovery: 'wakeHost',
  wakeEnvironmentId: relayedId
}
type ToastOptions = { description?: string; action?: { label: string; onClick: () => void } }
const lastToast = (): ToastOptions => {
  const options: unknown = toastError.mock.calls.at(-1)?.[1]
  return typeof options === 'object' && options !== null ? options : {}
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'windows' })])
  // Its machine is connected, so the host is asleep there and wakeable.
  useAppStore.getState().setRuntimeEnvironmentStatus('windows', {
    status: {
      runtimeId: 'windows-runtime',
      rendererGraphEpoch: 1,
      graphStatus: 'ready',
      authoritativeWindowId: null,
      liveTabCount: 0,
      liveLeafCount: 0
    },
    checkedAt: 1
  })
  toastError.mockReset()
  rpc.mockReset()
  rpc.mockResolvedValue({})
  setRelayedWslHosts([
    {
      environmentId: relayedId,
      pairedEnvironmentId: 'windows',
      pairedName: 'hostbox',
      label: 'Ubuntu',
      distro: 'Ubuntu',
      relay: 'unavailable',
      idle: true
    }
  ])
})

afterEach(() => setRelayedWslHosts([]))

describe('an agent launch refused on a relayed WSL host asleep on its machine', () => {
  it('reaches nothing itself, and its Wake action wakes the host once', async () => {
    refuseUnavailableAgentTabLaunch({ agent: 'claude' }, asleep, true)
    expect(rpc).not.toHaveBeenCalled()
    const options = lastToast()
    expect(options.description).toBe(ASLEEP)
    expect(options.action?.label).toBe('Wake')

    options.action?.onClick()
    await vi.waitFor(() => expect(rpc).toHaveBeenCalledOnce())
    expect(rpc).toHaveBeenCalledWith(
      { kind: 'environment', environmentId: relayedId },
      'ui.get',
      undefined,
      expect.objectContaining({ wake: true })
    )
  })

  it('offers no Wake for any other refusal', () => {
    refuseUnavailableAgentTabLaunch(
      { agent: 'claude' },
      { kind: 'withheld', reason: 'stopped', recovery: 'reconnectServer' },
      true
    )
    expect(lastToast().action).toBeUndefined()
  })
})
