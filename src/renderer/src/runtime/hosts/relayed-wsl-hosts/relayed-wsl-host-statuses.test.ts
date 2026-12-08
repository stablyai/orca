import { beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { hostCapabilitiesFrom } from '@/lib/agent-session/launch/routing/agent-launch-route-input'
import { readRuntimeStatuses } from '@/store/slices/runtime-status/views/runtime-status-owner'
import { STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY } from '../../../../../shared/agent-session/capabilities/agent-session-runtime-capabilities'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { toRelayedWslHostEnvironmentId } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import type { RelayedWslHostView } from '../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type { RuntimeStatus } from '../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import {
  appRelayedWslHostStatusStore,
  syncRelayedWslHostStatuses
} from './relayed-wsl-host-statuses'

const relayedId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl-ubuntu'
})
const view: RelayedWslHostView = {
  environmentId: relayedId,
  pairedEnvironmentId: 'windows',
  pairedName: 'Windows PC',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready'
}
const status: RuntimeStatus = {
  runtimeId: 'wsl-runtime',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0,
  hostPlatform: 'linux',
  capabilities: [STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY]
}
const capabilities = () =>
  hostCapabilitiesFrom(readRuntimeStatuses(), toRuntimeExecutionHostId(relayedId))

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'windows' })])
})

describe('a paired machine’s relayed WSL host status', () => {
  it('gives Chat the host’s own capabilities once its machine lists it, across catalog reads', async () => {
    expect(capabilities()).toBeNull()
    await syncRelayedWslHostStatuses([view], appRelayedWslHostStatusStore(), async () => status)
    expect(capabilities()).toContain(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
    useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'windows' })])
    expect(capabilities()).toContain(STRUCTURED_AGENT_SESSION_RUNTIME_CAPABILITY)
    // Its machine unpaired: the host goes with it.
    useAppStore.getState().setRuntimeEnvironments([])
    expect(capabilities()).toBeNull()
  })

  it('drops a host its machine no longer lists, and never reads a stopped or outdated one', async () => {
    await syncRelayedWslHostStatuses([view], appRelayedWslHostStatusStore(), async () => status)
    const read = vi.fn(async () => status)
    await syncRelayedWslHostStatuses(
      [{ ...view, environmentId: `${relayedId}x`, stopped: true }],
      appRelayedWslHostStatusStore(),
      read
    )
    expect(capabilities()).toBeNull()
    await syncRelayedWslHostStatuses(
      [{ ...view, needsUpdate: true }],
      appRelayedWslHostStatusStore(),
      read
    )
    expect(read).not.toHaveBeenCalled()
  })
})
