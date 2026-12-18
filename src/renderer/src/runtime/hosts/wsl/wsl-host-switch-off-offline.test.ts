// @vitest-environment happy-dom
// Decision 4: once the bridge is offline, the WSL hosts switch off means no host connects. Today
// (gate off) a saved host keeps serving with the switch off, so focusing its project connects it.

import { afterEach, describe, expect, it, vi } from 'vitest'
import { renderHook } from '@testing-library/react'
import { useAppStore } from '@/store'
import { getDefaultSettings } from '../../../../../shared/orca-profiles/constants'
import type { PublicKnownRuntimeEnvironment } from '../../../../../shared/remote-runtime/host-catalog/runtime-environments'
import type { Repo } from '../../../../../shared/repository/repo-types'
import { registerWslHostIpcBridge } from './wsl-host-ipc-bridge'
import { selectWslHostEnvironmentUnavailableReason } from './wsl-host-availability'
import { useWslHostsEnabled } from './use-wsl-hosts-enabled'

const wslEnvironment: PublicKnownRuntimeEnvironment = {
  id: 'wsl-1',
  name: 'Ubuntu',
  createdAt: 1,
  updatedAt: 1,
  pairingRevision: 1,
  lastUsedAt: null,
  runtimeId: 'rt-wsl-1',
  endpoints: [{ id: 'ws', kind: 'websocket', label: 'WebSocket', endpoint: 'ws://127.0.0.1:1' }],
  preferredEndpointId: 'ws',
  orcadDeployment: { kind: 'wsl', distro: 'Ubuntu', localPort: 1, remotePort: 1 }
}

const movedRepo: Repo = {
  id: 'repo-1',
  path: '/home/me/proj',
  displayName: 'proj',
  badgeColor: '#000',
  addedAt: 1,
  executionHostId: 'runtime:wsl-1'
}

afterEach(() => {
  vi.unstubAllGlobals()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function focusMovedProject(bridgeOffline: boolean): ReturnType<typeof vi.fn> {
  const focusHost = vi.fn(async () => {})
  vi.stubGlobal('api', {
    ...window.api,
    runtimeEnvironments: {
      wslHosts: {
        onStatusChanged: () => () => {},
        getStatuses: async () => [],
        setVisibleWork: async () => {},
        focusHost
      }
    }
  })
  useAppStore.setState({
    settings: { ...getDefaultSettings('/home/test'), experimentalWslHosts: false },
    runtimeEnvironments: [wslEnvironment],
    repos: [movedRepo],
    activeWorktreeId: 'repo-1::/home/me/proj',
    wslBridgeOffline: bridgeOffline
  })
  const unsubs: (() => void)[] = []
  registerWslHostIpcBridge(unsubs)
  unsubs.forEach((unsub) => unsub())
  return focusHost
}

describe('the WSL hosts switch off', () => {
  it('today (gate off): a saved host still serves, so focusing its project connects it', () => {
    expect(focusMovedProject(false)).toHaveBeenCalledWith({ environmentId: 'wsl-1' })
    expect(selectWslHostEnvironmentUnavailableReason(useAppStore.getState())).toBeNull()
  })

  it('with the bridge offline: no host connects, and its projects read as turned off', () => {
    expect(focusMovedProject(true)).not.toHaveBeenCalled()
    expect(selectWslHostEnvironmentUnavailableReason(useAppStore.getState())).toBe('turned-off')
  })
})

describe("Settings' Connect on a saved host", () => {
  const connectOffered = (bridgeOffline: boolean): boolean => {
    vi.stubGlobal('api', { ...window.api, runtimeEnvironments: { wslHosts: {} } })
    useAppStore.setState({
      settings: { ...getDefaultSettings('/home/test'), experimentalWslHosts: false },
      runtimeEnvironments: [wslEnvironment],
      wslBridgeOffline: bridgeOffline
    })
    return renderHook(() => useWslHostsEnabled()).result.current
  }

  it('stays offered with the switch off today, and is withdrawn once the bridge is offline', () => {
    expect(connectOffered(false)).toBe(true)
    // Main refuses it too; the row shows "turned off" and offers the switch instead.
    expect(connectOffered(true)).toBe(false)
  })
})

describe("main's capability", () => {
  it('turns the offline state on in the window only when main says so', async () => {
    const run = async (bridgeOffline: boolean | undefined): Promise<boolean> => {
      useAppStore.setState(useAppStore.getInitialState(), true)
      vi.stubGlobal('api', {
        ...window.api,
        runtimeEnvironments: {
          wslHosts: {
            onStatusChanged: () => () => {},
            getStatuses: async () => [],
            setVisibleWork: async () => {},
            getCapability: async () => ({ serverFiles: true, bridgeOffline })
          }
        }
      })
      const unsubs: (() => void)[] = []
      registerWslHostIpcBridge(unsubs)
      await new Promise((resolve) => setTimeout(resolve, 0))
      unsubs.forEach((unsub) => unsub())
      return useAppStore.getState().wslBridgeOffline
    }
    expect(await run(true)).toBe(true)
    // An older main sends no field: off.
    expect(await run(undefined)).toBe(false)
  })
})
