import { beforeEach, expect, it, vi } from 'vitest'
import type { BackendBootstrap } from '../../shared/backend/backend-service-contract'
import type { BackendPortRpc } from '../../shared/backend/backend-port-rpc'
import type * as Gate from '../wsl/host-lifecycle/wsl-host-gate'
import type { BackendCoreHost } from './core-runtime'

// The desktop backend core takes main's WSL gate, then hands main's WSL steps to the store load.
const { calls } = vi.hoisted(() => {
  const calls: string[] = []
  return { calls }
})

vi.mock('../wsl/host-lifecycle/wsl-host-gate', async (importOriginal) => ({
  ...(await importOriginal<typeof Gate>()),
  adoptWslHostsGate: (gate: Gate.WslHostsResolvedGate) => {
    calls.push(`adopt:${gate.state}`)
  }
}))
vi.mock('../wsl/host-lifecycle/wsl-host-gate-startup', () => ({
  configureWslHostsGateFromDisk: async (userDataPath: string, version: string) => {
    calls.push(`disk:${userDataPath}:${version}`)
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

const control: Pick<BackendPortRpc, 'call'> = { call: async () => null }

async function start(wslHostsGate?: BackendBootstrap['wslHostsGate']): Promise<void> {
  const config: BackendBootstrap = {
    protocol: 1,
    requiredCapabilities: [],
    services: ['runtime'],
    build: '1.2.3',
    paths: { userData: '/user-data' },
    appPath: '/app',
    isPackaged: false,
    wslHostsGate
  }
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
}

beforeEach(() => {
  calls.length = 0
})

it("takes main's resolved gate before activation, and passes the WSL startup steps", async () => {
  await start({ state: 'serve-only', policy: 'block', movedProjects: 'keep' })
  expect(calls).toEqual(['adopt:serve-only', 'activate:with-wsl-startup'])
})

it('reads the gate from disk, as main does, only when main sent none', async () => {
  await start()
  expect(calls).toEqual(['disk:/user-data:1.2.3', 'activate:with-wsl-startup'])
})
