import { beforeEach, describe, expect, it, vi } from 'vitest'
import {
  BACKEND_RUNTIME_CALL_METHOD,
  type BackendRuntimeCallParams
} from '../../shared/backend/backend-runtime-contract'
import type { BackendPortRpc } from '../../shared/backend/backend-port-rpc'
import type { BackendBootstrap } from '../../shared/backend/backend-service-contract'
import type { BackendServiceCleanup } from './service-composition'
import type { OrcaRuntimeService } from '../runtime/orca-runtime'
import type { Store } from '../persistence/loading-store/store'
import type { BackendExposedCoreServices } from './core-runtime'

const claimCalls = vi.hoisted(() => {
  const calls: { item: unknown; target: unknown; opts: { cause?: string } }[] = []
  return calls
})

vi.mock('./backend-wsl-startup', () => ({
  configureBackendWslHostsGate: async () => {},
  createBackendWslStartup: () => () => {}
}))
vi.mock('../orcad/profile-state/orcad-profile-state-startup', () => ({
  setDesktopCoreWslStartup: () => {}
}))
vi.mock('../persistence/profile-state/access/profile-state-access', () => ({
  acquireProfileStateRuntimeAdmission: () => ({ release: () => {} })
}))
vi.mock('../browser/network/execution-routes/browser-network-proxy-settings-source', () => ({
  setNetworkProxySettingsSource: () => {}
}))
vi.mock('./backend-jira-bridge', () => ({
  installBackendJiraBridge: () => () => {},
  readBackendJiraImage: async () => null
}))
vi.mock('./backend-core-ipc-registration', () => ({
  installBackendAgentStatusPublisher: () => {},
  agentStatusPublisher: () => () => {},
  registerBackendCoreIpcHandlers: () => {}
}))
vi.mock('./backend-catalog-ipc-registration', () => ({
  installBackendWindowsGitEnvironment: async () => () => {},
  registerBackendCatalogIpcHandlers: () => () => {}
}))
vi.mock('./backend-window-host', () => ({
  installBackendWindowHost: () => ({ dispose: () => {} })
}))
vi.mock('./backend-integration-ipc-registration', () => ({
  registerBackendIntegrationIpcHandlers: () => {}
}))
vi.mock('./backend-terminal-ipc-host', () => ({
  createBackendTerminalIpcHost: () => ({
    desktopTerminal: {},
    direct: {},
    attachRuntime: () => {},
    cleanupSender: () => {},
    invoke: async () => null,
    notify: () => {},
    dispose: () => {}
  })
}))
vi.mock('./backend-terminal-preview', () => ({
  BackendTerminalPreview: class {
    withPty<T>(direct: T): T {
      return direct
    }
    dispose(): void {}
  }
}))
vi.mock('./core-runtime-activation', () => ({
  activateBackendRuntime: async (opts: {
    exposeRuntime: (
      runtime: OrcaRuntimeService,
      store: Store,
      services: BackendExposedCoreServices
    ) => void
  }) => {
    const fakeRuntimeRaw = {
      isAuthorized: () => true,
      getRuntimeId: () => 'rt-backend',
      cleanupSubscriptionsForConnection: () => {},
      windowOwnership: {
        claim: async (item: unknown, target: unknown, callOpts: { cause?: string }) => {
          claimCalls.push({ item, target, opts: callOpts })
          return { ok: true, windowKey: 'win-2' }
        }
      }
    }
    const fakeStoreRaw = {
      getSettings: () => ({ httpProxyUrl: null, httpProxyBypassRules: null })
    }
    const fakeServicesRaw = {}
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Stub exposes only the runtime surface touched by RpcDispatcher and window.claim in this test.
    const fakeRuntime = fakeRuntimeRaw as unknown as OrcaRuntimeService
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Stub exposes only Store.getSettings read during host bootstrap.
    const fakeStore = fakeStoreRaw as unknown as Store
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: IPC registration helpers are mocked, so services are unused in this test.
    const fakeServices = fakeServicesRaw as unknown as BackendExposedCoreServices
    opts.exposeRuntime(fakeRuntime, fakeStore, fakeServices)
  }
}))

import { startDesktopBackendRuntimeHost } from './backend-runtime-host'

describe('startDesktopBackendRuntimeHost runtime-call.dispatch windowKey', () => {
  beforeEach(() => {
    claimCalls.length = 0
  })

  it('passes windowKey into RpcContext so window.claim runs as cause user instead of agent', async () => {
    const cleanups: BackendServiceCleanup[] = []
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
    const host = await startDesktopBackendRuntimeHost({
      config,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Minimal control stub for unit test.
      control: control as BackendPortRpc,
      abortSignal: new AbortController().signal,
      progress: () => {},
      registerCleanup: (fn) => cleanups.push(fn),
      runQuitHandlers: () => {}
    })

    const signal = new AbortController().signal
    const claimParams = {
      item: { kind: 'workspace', hostId: 'local', workspaceKey: 'repo::wt-1' },
      target: 'new-window'
    }
    const withWindowKey: BackendRuntimeCallParams = {
      method: 'window.claim',
      params: claimParams,
      connectionId: 'desktop-renderer:10:1',
      windowKey: 'main'
    }
    const withoutWindowKey: BackendRuntimeCallParams = {
      method: 'window.claim',
      params: claimParams,
      connectionId: 'desktop-renderer:10:1'
    }

    try {
      const resUser = await host.invokeControl(BACKEND_RUNTIME_CALL_METHOD, withWindowKey, signal)
      const resAgent = await host.invokeControl(
        BACKEND_RUNTIME_CALL_METHOD,
        withoutWindowKey,
        signal
      )
      expect(resUser).toMatchObject({ ok: true })
      expect(resAgent).toMatchObject({ ok: true })
      expect(claimCalls.map((call) => call.opts.cause)).toEqual(['user', 'agent'])
    } finally {
      for (const cleanup of cleanups.toReversed()) {
        await cleanup({ failed: false })
      }
    }
  })
})
