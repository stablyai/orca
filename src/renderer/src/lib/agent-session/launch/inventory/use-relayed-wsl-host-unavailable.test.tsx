// @vitest-environment happy-dom
import { act, cleanup, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { publicRuntimeEnvironment } from '@/runtime/rpc/testing/paired-runtime-environment-test-fixture'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { toRelayedWslHostEnvironmentId } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-id'
import { setRelayedWslHosts } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-hosts'
import type { RelayedWslHostView } from '../../../../../../shared/remote-runtime/relay/relayed-wsl-host-view'
import type { RuntimeStatus } from '../../../../../../shared/remote-runtime/session-graph/runtime-session-contracts'
import { installRelayedWslHostStatuses } from '@/runtime/hosts/relayed-wsl-hosts/relayed-wsl-host-status-install'
import { useRelayedWslHostReach } from './use-relayed-wsl-host-unavailable'

let uninstall = () => {}

const relayedId = toRelayedWslHostEnvironmentId({
  pairedEnvironmentId: 'windows',
  hostEnvironmentId: 'wsl-ubuntu'
})
const view: RelayedWslHostView = {
  environmentId: relayedId,
  pairedEnvironmentId: 'windows',
  pairedName: 'hostbox',
  label: 'Ubuntu',
  distro: 'Ubuntu',
  relay: 'ready'
}
const machineStatus: RuntimeStatus = {
  runtimeId: 'windows-runtime',
  rendererGraphEpoch: 1,
  graphStatus: 'ready',
  authoritativeWindowId: null,
  liveTabCount: 0,
  liveLeafCount: 0
}

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useAppStore.getState().setRuntimeEnvironments([publicRuntimeEnvironment({ id: 'windows' })])
  // As at startup: the catalog asks the store whether the machine is connected before re-reading.
  uninstall = installRelayedWslHostStatuses()
})

afterEach(() => {
  cleanup()
  uninstall()
  vi.unstubAllGlobals()
  setRelayedWslHosts([])
})

describe('a relayed WSL host that stopped after its machine listed it as ready', () => {
  it('shows the machine’s start hint once a refused call reads the list again', async () => {
    useAppStore
      .getState()
      .setRuntimeEnvironmentStatus('windows', { status: machineStatus, checkedAt: 1 })
    setRelayedWslHosts([view])
    vi.stubGlobal('window', {
      api: {
        runtimeEnvironments: {
          // The machine now lists it as stopped, and refuses calls to it.
          listRelayedWslHosts: async () => [
            { pairedEnvironmentId: 'windows', hosts: [{ ...view, stopped: true }] }
          ],
          call: async (request: { method: string }) => ({
            id: request.method,
            ok: false,
            error: { code: 'remote_runtime_unavailable', message: 'refused' }
          })
        }
      }
    })
    const { result } = renderHook(() => useRelayedWslHostReach(relayedId))
    expect(result.current).toEqual({ kind: 'reachable' })
    await act(async () => {
      await callRuntimeRpc(
        { kind: 'environment', environmentId: relayedId },
        'preflight.detectAgents'
      ).catch(() => {})
    })
    await vi.waitFor(() =>
      expect(result.current).toMatchObject({
        kind: 'unavailable',
        reason: expect.stringMatching(/Start it in Quibo on hostbox/)
      })
    )
  })

  it('reads as checking, not failed, while its machine is still being reached', () => {
    setRelayedWslHosts([view])
    const { result } = renderHook(() => useRelayedWslHostReach(relayedId))
    expect(result.current).toEqual({ kind: 'checking' })
  })
})
