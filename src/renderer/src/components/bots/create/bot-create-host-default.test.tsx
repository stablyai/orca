// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../../shared/execution-host/execution-host'
import { BOTS_CREATE_RUNTIME_CAPABILITY } from '../../../../../shared/bot-runtime-capabilities'
import { useBotCreateHost } from './bot-create-hosts'

const hoisted = vi.hoisted(() => ({
  windows: false,
  statuses: new Map<string, unknown>(),
  wake: vi.fn(() => Promise.resolve())
}))

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: () => new Promise(() => {})
}))
vi.mock('@/store/slices/runtime-status/views/use-runtime-status-view', () => ({
  useRuntimeStatusByEnvironmentId: () => hoisted.statuses
}))
vi.mock('@/runtime/hosts/connections/runtime-host-connection-state', () => ({
  runtimeHostConnectionStateForEntry: (entry: unknown) => (entry ? 'connected' : 'disconnected')
}))
vi.mock('@/runtime/hosts/wsl/wsl-host-user-start', () => ({
  startWslHostAndReloadProjects: hoisted.wake
}))
vi.mock('@/lib/files/os-open/windows-path-access', async (original) => ({
  ...(await original<object>()),
  isWindowsDesktopClient: () => hoisted.windows
}))

const WSL = 'wsl-ubuntu-58211'
const wslHostId = toRuntimeExecutionHostId(WSL)
const connected = {
  status: { hostPlatform: 'linux', capabilities: [BOTS_CREATE_RUNTIME_CAPABILITY] }
}

function setDefault(settings: Record<string, unknown>): void {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hooks read only these settings
  useAppStore.setState({ settings: settings as never })
}

beforeEach(() => {
  vi.stubGlobal('api', {})
  hoisted.windows = false
  hoisted.statuses = new Map([[WSL, connected]])
  hoisted.wake.mockClear()
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: botCreateHosts reads only id, name and orcadDeployment here
    runtimeEnvironments: [
      {
        id: WSL,
        name: 'Ubuntu (WSL)',
        endpoints: [],
        preferredEndpointId: null,
        orcadDeployment: { kind: 'wsl', distro: 'Ubuntu' }
      }
    ] as never
  })
  setDefault({ activeRuntimeEnvironmentId: WSL })
})

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

it('starts a new bot on a connected default host, such as a WSL host', () => {
  const { result } = renderHook(() => useBotCreateHost(true))
  expect(result.current.host.hostId).toBe(wslHostId)
  expect(result.current.defaultUnavailable).toBeNull()
})

it('starts on the Windows runtime default distro while this computer is the default host', () => {
  hoisted.windows = true
  setDefault({ localWindowsRuntimeDefault: { kind: 'wsl', distro: 'ubuntu' } })
  const { result } = renderHook(() => useBotCreateHost(true))
  expect(result.current.host.hostId).toBe(wslHostId)
})

it('opens on this computer without waking a sleeping default WSL host, and says why', () => {
  hoisted.statuses = new Map()
  useAppStore.setState({
    wslHostStatuses: {
      [WSL]: { environmentId: WSL, distro: 'Ubuntu', state: 'idle', detail: null }
    }
  })
  const { result } = renderHook(() => useBotCreateHost(true))
  expect(result.current.host.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
  expect(result.current.busy).toBe(false)
  expect(result.current.defaultUnavailable?.hostId).toBe(wslHostId)
  expect(hoisted.wake).not.toHaveBeenCalled()
})

it('opens on this computer when the default host is stopped or offline', () => {
  hoisted.statuses = new Map()
  const { result } = renderHook(() => useBotCreateHost(true))
  expect(result.current.host.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
  expect(result.current.host.blocked).toBeUndefined()
  expect(result.current.defaultUnavailable).toMatchObject({ hostId: wslHostId, blocked: 'offline' })
})

it('keeps this computer in a paired web window', () => {
  vi.stubGlobal('__ORCA_WEB_CLIENT__', true)
  const { result } = renderHook(() => useBotCreateHost(true))
  expect(result.current.host.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
})

it('keeps an explicit starting host over the default one', () => {
  const { result } = renderHook(() => useBotCreateHost(true, undefined, LOCAL_EXECUTION_HOST_ID))
  expect(result.current.host.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
})

it('does not move the dialog when the default host connects while it is open', () => {
  hoisted.statuses = new Map()
  const { result, rerender } = renderHook(() => useBotCreateHost(true))
  hoisted.statuses = new Map([[WSL, connected]])
  rerender()
  expect(result.current.host.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
})

it('goes back to the default host after the owner picks another and the dialog resets', () => {
  const { result } = renderHook(() => useBotCreateHost(true))
  expect(result.current.dirty).toBe(false)
  act(() => result.current.setHostId(LOCAL_EXECUTION_HOST_ID))
  expect(result.current.host.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
  expect(result.current.dirty).toBe(true)
  act(() => result.current.reset())
  expect(result.current.host.hostId).toBe(wslHostId)
  expect(result.current.dirty).toBe(false)
})

it('hands a seeded WSL host that goes idle while open back to this computer, without waking it', () => {
  const { result, rerender } = renderHook(() => useBotCreateHost(true))
  expect(result.current.host.hostId).toBe(wslHostId)
  hoisted.statuses = new Map()
  act(() =>
    useAppStore.setState({
      wslHostStatuses: {
        [WSL]: { environmentId: WSL, distro: 'Ubuntu', state: 'idle', detail: null }
      }
    })
  )
  rerender()
  expect(result.current.host.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
  expect(result.current.busy).toBe(false)
  expect(result.current.defaultUnavailable?.hostId).toBe(wslHostId)
  expect(hoisted.wake).not.toHaveBeenCalled()
})
