// @vitest-environment happy-dom
import { act, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import {
  LOCAL_EXECUTION_HOST_ID,
  toRuntimeExecutionHostId
} from '../../../../shared/execution-host/execution-host'
import { useBotCreateHost } from './bot-create-hosts'

vi.mock('@/runtime/rpc/calls/runtime-rpc-call', () => ({
  callRuntimeRpc: () => new Promise(() => {})
}))

const WSL = 'wsl-ubuntu-58211'
const wslHostId = toRuntimeExecutionHostId(WSL)

beforeEach(() => {
  vi.stubGlobal('api', {})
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
    ] as never,
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these settings
    settings: { activeRuntimeEnvironmentId: WSL } as never
  })
})

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  vi.unstubAllGlobals()
})

it('starts a new bot on the default host for new projects, such as a WSL host', () => {
  const { result } = renderHook(() => useBotCreateHost(true))
  expect(result.current.host.hostId).toBe(wslHostId)
})

it('keeps an explicit starting host over the default one', () => {
  const { result } = renderHook(() => useBotCreateHost(true, undefined, LOCAL_EXECUTION_HOST_ID))
  expect(result.current.host.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
})

it('goes back to the default host after the owner picks another and the dialog resets', () => {
  const { result } = renderHook(() => useBotCreateHost(true))
  act(() => result.current.setHostId(LOCAL_EXECUTION_HOST_ID))
  expect(result.current.host.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
  act(() => result.current.reset())
  expect(result.current.host.hostId).toBe(wslHostId)
})

it('falls back to this computer when the default host is not listed', () => {
  useAppStore.setState({
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the hook reads only these settings
    settings: { activeRuntimeEnvironmentId: 'gone-58211' } as never
  })
  const { result } = renderHook(() => useBotCreateHost(true))
  expect(result.current.host.hostId).toBe(LOCAL_EXECUTION_HOST_ID)
})
