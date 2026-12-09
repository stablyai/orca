import { expect, it, vi } from 'vitest'
import type { BackendBootstrap } from '../../shared/backend/backend-service-contract'
import type { BackendPortRpc } from '../../shared/backend/backend-port-rpc'
import type { BackendCoreHost } from './core-runtime'

// The desktop backend core resolves the WSL gate itself, then hands main's WSL steps to the store load.
const { calls } = vi.hoisted(() => {
  const calls: string[] = []
  return { calls }
})

vi.mock('../wsl/host-lifecycle/wsl-host-gate-startup', () => ({
  configureWslHostsGateFromDisk: async (userDataPath: string, version: string) => {
    calls.push(`gate:${userDataPath}:${version}`)
  }
}))
vi.mock('./core-runtime-activation', () => ({
  activateBackendRuntime: async (host: BackendCoreHost) => {
    calls.push(host.wslStartup ? 'activate:with-wsl-startup' : 'activate:without-wsl-startup')
    return { readiness: {} }
  }
}))
vi.mock('../persistence/profile-state/access/profile-state-access', () => ({
  acquireProfileStateRuntimeAdmission: () => ({ release: () => {} })
}))

import { startDesktopBackendRuntimeHost } from './backend-runtime-host'

it('resolves the gate from disk before activation, and passes the WSL startup steps', async () => {
  const config: BackendBootstrap = {
    protocol: 1,
    requiredCapabilities: [],
    services: ['runtime'],
    build: '1.2.3',
    paths: { userData: '/user-data' },
    appPath: '/app',
    isPackaged: false
  }
  const control: Pick<BackendPortRpc, 'call'> = { call: async () => null }
  await expect(
    startDesktopBackendRuntimeHost({
      config,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Activation is mocked, so no control call is made.
      control: control as BackendPortRpc,
      abortSignal: new AbortController().signal,
      progress: () => {},
      registerCleanup: () => {},
      runQuitHandlers: () => {}
    })
  ).rejects.toThrow('did not expose runtime')
  expect(calls).toEqual(['gate:/user-data:1.2.3', 'activate:with-wsl-startup'])
})
