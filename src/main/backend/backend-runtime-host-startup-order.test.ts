import { afterEach, expect, it, vi } from 'vitest'
import type { BackendBootstrap } from '../../shared/backend/backend-service-contract'
import type { BackendPortRpc } from '../../shared/backend/backend-port-rpc'
import type { GlobalSettings } from '../../shared/settings/global-settings-types'
import {
  _resetRequireOsBackedCredentialProtectionForTests,
  isOsBackedCredentialProtectionRequired
} from '../../shared/secure-storage/credential-protection-requirement'
import type { Store } from '../persistence/loading-store/store'

const { calls, requiredDuringActivation } = vi.hoisted(() => {
  const calls: string[] = []
  return { calls, requiredDuringActivation: { value: false } }
})

vi.mock('../wsl/host-lifecycle/wsl-host-gate', async (importOriginal) => ({
  ...(await importOriginal()),
  adoptWslHostsGate: (gate: { state: string }) => {
    calls.push(`adopt:${gate.state}`)
  }
}))
vi.mock('../wsl/host-lifecycle/wsl-host-gate-startup', () => ({
  configureWslHostsGateFromDisk: async (userDataPath: string, version: string) => {
    calls.push(`disk:${userDataPath}:${version}`)
  }
}))
vi.mock('../orcad/profile-state/orcad-profile-state-startup', () => ({
  setDesktopCoreWslStartup: (steps: unknown) => {
    calls.push(steps ? 'wsl-steps-set' : 'wsl-steps-cleared')
  }
}))
vi.mock('../persistence/profile-state/access/profile-state-access', () => ({
  acquireProfileStateRuntimeAdmission: () => ({ release: () => {} })
}))
vi.mock('../startup/profile-startup/onboarding-settlement', () => ({
  prepareBackendFirstRunEducation: async () => {
    calls.push('education')
  }
}))
vi.mock('./core-runtime-activation', () => ({
  activateBackendRuntime: async (host: {
    prepareFirstRunEducation?: (store: Store) => Promise<void>
  }) => {
    calls.push('activate')
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial Store fake; only getSettings and onSettingsChanged are exercised, activation is mocked
    const fakeStore = {
      getSettings: () =>
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: partial GlobalSettings fake; only the fields below are read on this path
        ({
          requireOsBackedCredentialProtection: true,
          terminalWindowsShell: 'powershell.exe',
          terminalWindowsPowerShellImplementation: 'auto'
        }) as GlobalSettings,
      // Windows preparation subscribes to settings changes; supply it so the fixture reaches
      // the expected activation error instead of failing during unrelated preparation.
      onSettingsChanged: () => () => {}
    } as unknown as Store
    await host.prepareFirstRunEducation?.(fakeStore)
    // Still inside activation: RPC start, connector/relay, and readiness publication happen
    // later in real activation, so the resolver must already be live at this point.
    requiredDuringActivation.value = isOsBackedCredentialProtectionRequired()
    calls.push('activation-callbacks-done')
    return { readiness: {} }
  }
}))

import { startDesktopBackendRuntimeHost } from './backend-runtime-host'
import type { BackendServiceCleanup } from './service-composition'

const cleanups: BackendServiceCleanup[] = []

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) {
    void cleanup({ failed: false })
  }
  _resetRequireOsBackedCredentialProtectionForTests()
})

it('registers the OS-backed resolver during activation, before the host can expose runtime or readiness', async () => {
  const config: BackendBootstrap = {
    protocol: 1,
    requiredCapabilities: [],
    services: ['runtime'],
    build: '1.2.3',
    paths: { userData: '/user-data' },
    appPath: '/app',
    isPackaged: false,
    wslHostsGate: { state: 'serve-only', policy: 'block', movedProjects: 'keep' }
  }
  await expect(
    startDesktopBackendRuntimeHost({
      config,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Activation is mocked, so no control call is made.
      control: { call: async () => null } as unknown as BackendPortRpc,
      abortSignal: new AbortController().signal,
      progress: () => {},
      registerCleanup: (cleanup) => {
        cleanups.push(cleanup)
      },
      runQuitHandlers: () => {}
    })
  ).rejects.toThrow('did not expose runtime')

  expect(calls).toEqual([
    'adopt:serve-only',
    'wsl-steps-set',
    'activate',
    'education',
    'activation-callbacks-done'
  ])
  expect(requiredDuringActivation.value).toBe(true)

  for (const cleanup of cleanups.splice(0)) {
    await cleanup({ failed: false })
  }
  expect(isOsBackedCredentialProtectionRequired()).toBe(false)
})
