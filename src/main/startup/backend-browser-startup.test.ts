import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { createDefaultLocalOrcaProfile } from '#shared/orca-profiles/orca-profiles'
import {
  assertTeamAllowsBrowserRpc,
  assertTeamAllowsBrowserUse,
  setAgentBrowserUseEnabledResolver
} from '../browser/browser-team-policy'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import {
  collectBackendBrowserStartupState,
  prepareDesktopBackendBrowserHost
} from '../backend/backend-browser-startup'
import {
  runtimeBrowserCommandsFactoryIsAvailable,
  runtimeBrowserCommandsFactoryIsHeadless,
  setRuntimeBrowserCommandsFactory
} from '../runtime/browser/installation/runtime-browser-commands-factory'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'
import type { Store } from '../persistence/loading-store/store'
import {
  resetBackendTeamCapabilities,
  startBackendTeamCapabilities
} from './backend-team-capabilities'
import { startBackendBrowserStartup } from './backend-browser-startup'

type HubStartupConfig = {
  orcaProfileId: string
  start: (hub: {
    initializeBrowserSessionsForApp: (opts: {
      listLocalSshTargetIds: () => Promise<string[]>
    }) => Promise<void>
    browserSiteDisplayController: { followZoomSettings: (settings: unknown) => void }
    browserManager: { setSiteDisplayController: (controller: unknown) => void }
    whenBrowserSessionsReadyForRestoredTabsFromHints: (hints: unknown) => Promise<void>
  }) => Promise<void>
}

const mocks = vi.hoisted(() => ({
  initializeTeamCapabilities: vi.fn<(...args: unknown[]) => Promise<void>>(),
  configureBrowserHubStartup: vi.fn<(config: HubStartupConfig) => void>(),
  browserHubNeededFromLocalFiles: vi.fn<() => Promise<boolean>>(),
  loadBrowserHub: vi.fn(),
  getLoadedBrowserHub: vi.fn<() => unknown>(),
  isBrowserHubLoading: vi.fn<() => boolean>(),
  hasBrowserRoutePartitionMaintenance: vi.fn<() => Promise<boolean>>()
}))

vi.mock('../orca-profiles/cloud-auth/initialize-team-capabilities', () => ({
  initializeTeamCapabilities: (...args: unknown[]) => mocks.initializeTeamCapabilities(...args)
}))

vi.mock('../browser/hub/browser-hub-loader', () => ({
  browserHubNeededFromLocalFiles: () => mocks.browserHubNeededFromLocalFiles(),
  configureBrowserHubStartup: (config: HubStartupConfig) =>
    mocks.configureBrowserHubStartup(config),
  getLoadedBrowserHub: () => mocks.getLoadedBrowserHub(),
  isBrowserHubLoading: () => mocks.isBrowserHubLoading(),
  loadBrowserHub: () => mocks.loadBrowserHub()
}))

vi.mock('../browser/routing/partitions/browser-route-partition-files', () => ({
  hasBrowserRoutePartitionMaintenance: () => mocks.hasBrowserRoutePartitionMaintenance()
}))

vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getOrcaProfileBrowserSessionMetaFile: (profileId: string) =>
    `/tmp/orca-test/profiles/${profileId}/browser-session-meta.json`
}))

const AGENT_CALLER = { kind: 'local-cli' as const }

afterEach(() => {
  setAgentBrowserUseEnabledResolver(null)
  setRuntimeBrowserCommandsFactory(null)
  resetBackendTeamCapabilities()
  vi.clearAllMocks()
})

describe('backend browser startup policy and session safety', () => {
  it('refuses agent browser commands in main until a settings snapshot arrives and whenever disabled', () => {
    mocks.hasBrowserRoutePartitionMaintenance.mockResolvedValue(false)
    mocks.browserHubNeededFromLocalFiles.mockResolvedValue(false)
    const nativeSettings = createDetachedNativeSettingsProjection('/tmp/home')
    const handle = startBackendBrowserStartup({
      orcaProfileId: 'default',
      profileDirectory: '/tmp/orca-test/profiles/default',
      nativeSettings,
      backend: { callRuntimeControl: vi.fn().mockRejectedValue(new Error('disconnected')) }
    })

    // Missing policy answer (before first settingsSnapshot) must fail closed.
    expect(() => assertTeamAllowsBrowserUse()).toThrow(/Agent Browser Use is turned off/)
    expect(() => assertTeamAllowsBrowserRpc('browser.navigate', AGENT_CALLER)).toThrow(
      /Agent Browser Use is turned off/
    )

    // Snapshot with setting disabled still refuses.
    nativeSettings.applySettings({ ...nativeSettings.getSettings(), agentBrowserUseEnabled: false })
    handle.onSettingsSnapshot()
    expect(() => assertTeamAllowsBrowserUse()).toThrow(/Agent Browser Use is turned off/)

    // Snapshot with setting enabled allows.
    nativeSettings.applySettings({ ...nativeSettings.getSettings(), agentBrowserUseEnabled: true })
    handle.onSettingsSnapshot()
    expect(() => assertTeamAllowsBrowserUse()).not.toThrow()

    // Disconnect clears confirmed policy state and fails closed again until next snapshot.
    handle.onBackendConnectionChanged(false)
    expect(() => assertTeamAllowsBrowserUse()).toThrow(/Agent Browser Use is turned off/)

    handle.dispose()
  })

  it('keeps backend browser policy fail-closed before store load, enforces store setting, and blocks stray providers', () => {
    const cleanups: (() => void)[] = []
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Factory is installed only to verify prepareDesktopBackendBrowserHost clears it.
    const unusedCommands = {} as RuntimeBrowserCommands
    setRuntimeBrowserCommandsFactory(() => unusedCommands, { headless: true })
    expect(runtimeBrowserCommandsFactoryIsHeadless()).toBe(true)

    const backendBrowser = prepareDesktopBackendBrowserHost((cleanup) => {
      cleanups.push(() => void cleanup({ failed: false }))
    })
    expect(runtimeBrowserCommandsFactoryIsAvailable()).toBe(false)
    expect(runtimeBrowserCommandsFactoryIsHeadless()).toBe(false)
    expect(() => assertTeamAllowsBrowserRpc('browser.navigate', AGENT_CALLER)).toThrow(
      /Agent Browser Use is turned off/
    )

    let enabled = false
    const defaults = getDefaultSettings('/tmp/home')
    backendBrowser.bindStore({
      getSettings: () => ({ ...defaults, agentBrowserUseEnabled: enabled })
    })
    expect(() => assertTeamAllowsBrowserRpc('browser.navigate', AGENT_CALLER)).toThrow(
      /Agent Browser Use is turned off/
    )

    enabled = true
    expect(() => assertTeamAllowsBrowserRpc('browser.navigate', AGENT_CALLER)).not.toThrow()

    for (const cleanup of cleanups.toReversed()) {
      cleanup()
    }
    // Unset resolver stays allowed (server without desktop keeps existing behavior).
    expect(() => assertTeamAllowsBrowserRpc('browser.navigate', AGENT_CALLER)).not.toThrow()
  })

  it('waits for team capabilities before initializing sessions and drops stale startup-state replies across disconnect', async () => {
    const order: string[] = []
    const teamDeferred = Promise.withResolvers<void>()
    mocks.initializeTeamCapabilities.mockImplementation(async () => {
      await teamDeferred.promise
      order.push('team-capabilities')
    })
    mocks.hasBrowserRoutePartitionMaintenance.mockResolvedValue(true)
    mocks.browserHubNeededFromLocalFiles.mockResolvedValue(false)
    mocks.getLoadedBrowserHub.mockReturnValue(null)
    mocks.isBrowserHubLoading.mockReturnValue(false)

    const startupDeferred = Promise.withResolvers<unknown>()
    const callRuntimeControl = vi
      .fn()
      .mockImplementation((_method, params: { args?: { call?: string }[] }) => {
        const call = params?.args?.[0]?.call
        if (call === 'listLocalSshTargetIds') {
          return Promise.reject(new Error('backend disconnected'))
        }
        if (call === 'getBrowserStartupState') {
          return startupDeferred.promise
        }
        return Promise.resolve(null)
      })

    const profile = createDefaultLocalOrcaProfile(1)
    void startBackendTeamCapabilities('/tmp/orca-test', profile)
    // Repeated call for same profile must not run initializeTeamCapabilities twice.
    void startBackendTeamCapabilities('/tmp/orca-test', profile)
    expect(mocks.initializeTeamCapabilities).toHaveBeenCalledTimes(1)

    const nativeSettings = createDetachedNativeSettingsProjection('/tmp/home')
    const handle = startBackendBrowserStartup({
      orcaProfileId: profile.id,
      profileDirectory: '/tmp/orca-test/profiles/default',
      nativeSettings,
      backend: { callRuntimeControl }
    })

    const hubConfig = mocks.configureBrowserHubStartup.mock.calls[0]?.[0]
    expect(hubConfig).toBeDefined()
    let capturedListSshTargets: (() => Promise<string[]>) | undefined
    const fakeHub = {
      initializeBrowserSessionsForApp: vi.fn(
        async (opts: { listLocalSshTargetIds: () => Promise<string[]> }) => {
          order.push('browser-sessions')
          capturedListSshTargets = opts.listLocalSshTargetIds
        }
      ),
      browserSiteDisplayController: { followZoomSettings: vi.fn() },
      browserManager: { setSiteDisplayController: vi.fn() },
      whenBrowserSessionsReadyForRestoredTabsFromHints: vi.fn()
    }

    const startPromise = hubConfig!.start(fakeHub)
    await Promise.resolve()
    expect(fakeHub.initializeBrowserSessionsForApp).not.toHaveBeenCalled()
    teamDeferred.resolve()
    await startPromise
    expect(order).toEqual(['team-capabilities', 'browser-sessions'])
    await expect(capturedListSshTargets!()).rejects.toThrow('backend disconnected')

    // Start a startup-state fetch on connect, then disconnect before it replies.
    handle.onBackendConnectionChanged(true)
    handle.onBackendConnectionChanged(false)
    startupDeferred.resolve({
      hasSavedBrowserTabs: true,
      restoredLocalTabSessions: [{ sessionProfileId: 'profile-a' }]
    })
    await Promise.resolve()
    await Promise.resolve()
    expect(mocks.loadBrowserHub).not.toHaveBeenCalled()

    handle.dispose()
  })

  it('deduplicates restored local tab session hints and ignores remote/client-hosted tabs', () => {
    type SessionState = ReturnType<Store['getWorkspaceSession']>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: collectBackendBrowserStartupState reads only browserTabsByWorktree and browserPagesByWorkspace.
    const localSession = {
      browserTabsByWorktree: {
        wt1: [
          { id: 't1', sessionProfileId: 'work', sessionPartition: 'persist:work' },
          { id: 't2', sessionProfileId: 'work', sessionPartition: 'persist:work' },
          { id: 't3', clientHost: { deviceId: 'mac-1' }, sessionProfileId: 'remote' },
          { id: 't4', docLocation: { kind: 'file' } },
          { id: 't5' }
        ]
      },
      browserPagesByWorkspace: {
        t1: [{ id: 'p1' }],
        t2: [{ id: 'p2' }],
        t5: [{ id: 'p5', remoteBrowserPageId: 'r1' }]
      }
    } as unknown as SessionState
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: collectBackendBrowserStartupState reads only browserTabsByWorktree and browserPagesByWorkspace.
    const sshSession = {
      browserTabsByWorktree: {
        wt2: [{ id: 't-ssh', sessionProfileId: 'ssh-only' }]
      },
      browserPagesByWorkspace: {}
    } as unknown as SessionState

    const result = collectBackendBrowserStartupState({
      getWorkspaceSessionHostIds: () => ['local', 'ssh:box-1'],
      getWorkspaceSession: (hostId) => (hostId === 'local' ? localSession : sshSession)
    })

    expect(result).toEqual({
      hasSavedBrowserTabs: true,
      restoredLocalTabSessions: [{ sessionPartition: 'persist:work', sessionProfileId: 'work' }]
    })
  })
})
