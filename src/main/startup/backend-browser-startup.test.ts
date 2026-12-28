import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  createDefaultLocalOrcaProfile,
  type OrcaProfileSummary
} from '#shared/orca-profiles/orca-profiles'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  assertTeamAllowsBrowserRpc,
  assertTeamAllowsBrowserUse,
  setAgentBrowserUseEnabledResolver
} from '../browser/browser-team-policy'
import { hasSavedBrowserTabs } from '../browser/sessions/saved-browser-tab-sessions'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import {
  collectBackendBrowserStartupState,
  prepareDesktopBackendBrowserHost
} from '../backend/backend-browser-startup'
import type * as InitializeTeamCapabilitiesModule from '../orca-profiles/cloud-auth/initialize-team-capabilities'
import type { TeamCapabilitiesLoadStatus } from '../orca-profiles/cloud-auth/initialize-team-capabilities'
import {
  runtimeBrowserCommandsFactoryIsAvailable,
  runtimeBrowserCommandsFactoryIsHeadless,
  setRuntimeBrowserCommandsFactory
} from '../runtime/browser/installation/runtime-browser-commands-factory'
import type { RuntimeBrowserCommands } from '../runtime/browser/commands/browser-commands'
import type { Store } from '../persistence/loading-store/store'
import {
  areBackendTeamCapabilitiesKnown,
  resetBackendTeamCapabilities,
  startBackendTeamCapabilities,
  whenBackendTeamCapabilitiesReady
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
  useActualTeamCapabilities: false,
  initializeTeamCapabilities: vi.fn<(...args: unknown[]) => Promise<TeamCapabilitiesLoadStatus>>(),
  configureBrowserHubStartup: vi.fn<(config: HubStartupConfig) => void>(),
  browserHubNeededFromLocalFiles: vi.fn<() => Promise<boolean>>(),
  loadBrowserHub: vi.fn(),
  getLoadedBrowserHub: vi.fn<() => unknown>(),
  isBrowserHubLoading: vi.fn<() => boolean>(),
  hasBrowserRoutePartitionMaintenance: vi.fn<() => Promise<boolean>>()
}))

vi.mock('../orca-profiles/cloud-auth/initialize-team-capabilities', async (importOriginal) => {
  const actual = await importOriginal<typeof InitializeTeamCapabilitiesModule>()
  return {
    initializeTeamCapabilities: (...args: Parameters<typeof actual.initializeTeamCapabilities>) =>
      mocks.useActualTeamCapabilities
        ? actual.initializeTeamCapabilities(...args)
        : mocks.initializeTeamCapabilities(...args)
  }
})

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
const HUMAN_CALLER = { kind: 'desktop' as const }

afterEach(() => {
  mocks.useActualTeamCapabilities = false
  setAgentBrowserUseEnabledResolver(null)
  setRuntimeBrowserCommandsFactory(null)
  resetBackendTeamCapabilities()
  vi.clearAllMocks()
})

describe('backend browser startup policy and session safety', () => {
  it('requires an explicit boolean settings answer for agents and never refuses human browsing', async () => {
    mocks.initializeTeamCapabilities.mockResolvedValue('known')
    mocks.hasBrowserRoutePartitionMaintenance.mockResolvedValue(false)
    mocks.browserHubNeededFromLocalFiles.mockResolvedValue(false)
    await startBackendTeamCapabilities('/tmp/orca-test', createDefaultLocalOrcaProfile(1))

    const nativeSettings = createDetachedNativeSettingsProjection('/tmp/home')
    const handle = startBackendBrowserStartup({
      orcaProfileId: 'default',
      profileDirectory: '/tmp/orca-test/profiles/default',
      nativeSettings,
      backend: { callRuntimeControl: vi.fn().mockRejectedValue(new Error('disconnected')) }
    })

    // Missing policy answer (before first settingsSnapshot) refuses agents, not human browsing.
    expect(() => assertTeamAllowsBrowserUse()).toThrow(/Agent Browser Use is turned off/)
    expect(() => assertTeamAllowsBrowserRpc('browser.navigate', AGENT_CALLER)).toThrow(
      /Agent Browser Use is turned off/
    )
    expect(() => assertTeamAllowsBrowserRpc('browser.goto', HUMAN_CALLER)).not.toThrow()

    // Empty or partial settings snapshot without an explicit boolean refuses agents, not people.
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Exercises malformed empty settings snapshot payload.
    const emptySnapshot = {} as GlobalSettings
    nativeSettings.applySettings(emptySnapshot)
    handle.onSettingsSnapshot(emptySnapshot)
    expect(() => assertTeamAllowsBrowserUse()).toThrow(/Agent Browser Use is turned off/)
    expect(() => assertTeamAllowsBrowserRpc('browser.goto', HUMAN_CALLER)).not.toThrow()

    // Snapshot with setting explicitly disabled refuses agents, not people.
    const disabledSettings = { ...getDefaultSettings('/tmp/home'), agentBrowserUseEnabled: false }
    nativeSettings.applySettings(disabledSettings)
    handle.onSettingsSnapshot(disabledSettings)
    expect(() => assertTeamAllowsBrowserUse()).toThrow(/Agent Browser Use is turned off/)
    expect(() => assertTeamAllowsBrowserRpc('browser.goto', HUMAN_CALLER)).not.toThrow()

    // Snapshot with setting explicitly enabled allows agents.
    const enabledSettings = { ...getDefaultSettings('/tmp/home'), agentBrowserUseEnabled: true }
    nativeSettings.applySettings(enabledSettings)
    handle.onSettingsSnapshot(enabledSettings)
    expect(() => assertTeamAllowsBrowserUse()).not.toThrow()

    // A later partial/empty snapshot or disconnect resets to fail-closed.
    nativeSettings.applySettings(emptySnapshot)
    handle.onSettingsSnapshot(emptySnapshot)
    expect(() => assertTeamAllowsBrowserUse()).toThrow(/Agent Browser Use is turned off/)

    nativeSettings.applySettings(enabledSettings)
    handle.onSettingsSnapshot(enabledSettings)
    expect(() => assertTeamAllowsBrowserUse()).not.toThrow()
    handle.onBackendConnectionChanged(false)
    expect(() => assertTeamAllowsBrowserUse()).toThrow(/Agent Browser Use is turned off/)

    handle.dispose()
  })

  it('keeps backend browser policy fail-closed on unknown team rules or missing switch and blocks stray providers', () => {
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
    expect(() => assertTeamAllowsBrowserRpc('browser.goto', HUMAN_CALLER)).not.toThrow()

    const defaults = getDefaultSettings('/tmp/home')
    // Unknown stored team rules refuse agents even with the local switch on, while allowing people.
    backendBrowser.bindStore(
      { getSettings: () => ({ ...defaults, agentBrowserUseEnabled: true }) },
      { teamCapabilitiesKnown: false }
    )
    expect(() => assertTeamAllowsBrowserRpc('browser.navigate', AGENT_CALLER)).toThrow(
      /Agent Browser Use is turned off/
    )
    expect(() => assertTeamAllowsBrowserRpc('browser.goto', HUMAN_CALLER)).not.toThrow()

    // Missing or false switch refuses agents; explicit true with known team rules allows them.
    let enabled: boolean | undefined = undefined
    backendBrowser.bindStore(
      { getSettings: () => ({ ...defaults, agentBrowserUseEnabled: enabled }) },
      { teamCapabilitiesKnown: true }
    )
    expect(() => assertTeamAllowsBrowserRpc('browser.navigate', AGENT_CALLER)).toThrow(
      /Agent Browser Use is turned off/
    )
    enabled = false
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

  it('keeps failed or unreadable team rules unknown until a retry succeeds, without blocking manual browsing', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      mocks.initializeTeamCapabilities
        .mockRejectedValueOnce(new Error('disk unreadable'))
        .mockResolvedValueOnce('unknown')
        .mockResolvedValueOnce('known')
      mocks.hasBrowserRoutePartitionMaintenance.mockResolvedValue(false)
      mocks.browserHubNeededFromLocalFiles.mockResolvedValue(false)

      const profile = createDefaultLocalOrcaProfile(1)
      const nativeSettings = createDetachedNativeSettingsProjection('/tmp/home')
      const enabledSettings = { ...getDefaultSettings('/tmp/home'), agentBrowserUseEnabled: true }
      const handle = startBackendBrowserStartup({
        orcaProfileId: profile.id,
        profileDirectory: '/tmp/orca-test/profiles/default',
        nativeSettings,
        backend: { callRuntimeControl: vi.fn().mockRejectedValue(new Error('disconnected')) }
      })
      nativeSettings.applySettings(enabledSettings)
      handle.onSettingsSnapshot(enabledSettings)

      // First attempt rejects -> stays unknown, refusing agents while allowing people.
      expect(await startBackendTeamCapabilities('/tmp/orca-test', profile)).toBe('unknown')
      expect(areBackendTeamCapabilitiesKnown()).toBe(false)
      expect(() => assertTeamAllowsBrowserUse()).toThrow(/Agent Browser Use is turned off/)
      expect(() => assertTeamAllowsBrowserRpc('browser.goto', HUMAN_CALLER)).not.toThrow()

      // Next need retries once more (returns unknown here); hub still initializes for manual browsing.
      const hubConfig = mocks.configureBrowserHubStartup.mock.calls[0]?.[0]
      const fakeHub = {
        initializeBrowserSessionsForApp: vi.fn(async () => {}),
        browserSiteDisplayController: { followZoomSettings: vi.fn() },
        browserManager: { setSiteDisplayController: vi.fn() },
        whenBrowserSessionsReadyForRestoredTabsFromHints: vi.fn()
      }
      await hubConfig!.start(fakeHub)
      expect(fakeHub.initializeBrowserSessionsForApp).toHaveBeenCalledTimes(1)
      expect(mocks.initializeTeamCapabilities).toHaveBeenCalledTimes(2)
      expect(areBackendTeamCapabilitiesKnown()).toBe(false)
      expect(() => assertTeamAllowsBrowserUse()).toThrow(/Agent Browser Use is turned off/)

      // Subsequent need retries once more and succeeds; afterwards cached as known.
      expect(await whenBackendTeamCapabilitiesReady()).toBe('known')
      expect(areBackendTeamCapabilitiesKnown()).toBe(true)
      expect(() => assertTeamAllowsBrowserUse()).not.toThrow()
      expect(await whenBackendTeamCapabilitiesReady()).toBe('known')
      expect(mocks.initializeTeamCapabilities).toHaveBeenCalledTimes(3)

      handle.dispose()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('reports purely local profiles as known and unreadable cloud profiles as unknown', async () => {
    mocks.useActualTeamCapabilities = true
    const missingUserData = '/tmp/orca-test-nonexistent-team-policy-dir'
    const localProfile = createDefaultLocalOrcaProfile(1)
    expect(await startBackendTeamCapabilities(missingUserData, localProfile)).toBe('known')
    expect(areBackendTeamCapabilitiesKnown()).toBe(true)

    const cloudProfile: OrcaProfileSummary = {
      ...localProfile,
      id: 'cloud-1',
      kind: 'cloud-linked',
      cloud: {
        cloudProfileId: 'cp-1',
        userId: 'user-1',
        email: 'user@example.com',
        activeOrgId: 'org-1',
        linkedAt: 1
      }
    }
    expect(await startBackendTeamCapabilities(missingUserData, cloudProfile)).toBe('unknown')
    expect(areBackendTeamCapabilitiesKnown()).toBe(false)
  })

  it('waits for team capabilities before initializing sessions and drops stale startup-state replies across disconnect', async () => {
    const order: string[] = []
    const teamDeferred = Promise.withResolvers<TeamCapabilitiesLoadStatus>()
    mocks.initializeTeamCapabilities.mockImplementation(async () => {
      const result = await teamDeferred.promise
      order.push('team-capabilities')
      return result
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
    teamDeferred.resolve('known')
    await startPromise
    expect(order).toEqual(['team-capabilities', 'browser-sessions'])
    await expect(capturedListSshTargets!()).rejects.toThrow('backend disconnected')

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

  it('selects local profiles first with zero remote reads once known, and still handles remote-only tabs', () => {
    type SessionState = ReturnType<Store['getWorkspaceSession']>
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Collector reads only browserTabsByWorktree and browserPagesByWorkspace.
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
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Empty local session for remote-only positive control.
    const emptySession = {
      browserTabsByWorktree: {},
      browserPagesByWorkspace: {}
    } as unknown as SessionState
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Remote-only session for positive control.
    const sshSession = {
      browserTabsByWorktree: {
        wt2: [{ id: 't-ssh', sessionProfileId: 'ssh-only' }]
      },
      browserPagesByWorkspace: {}
    } as unknown as SessionState

    let remoteReads = 0
    const localFirstSource = {
      getWorkspaceSessionHostIds: () => ['ssh:box-1', 'local'] as const,
      getWorkspaceSession: (hostId?: string | null) => {
        if (hostId !== 'local') {
          remoteReads += 1
          return sshSession
        }
        return localSession
      }
    }
    expect(collectBackendBrowserStartupState(localFirstSource)).toEqual({
      hasSavedBrowserTabs: true,
      restoredLocalTabSessions: [{ sessionPartition: 'persist:work', sessionProfileId: 'work' }]
    })
    expect(hasSavedBrowserTabs(localFirstSource)).toBe(true)
    expect(remoteReads).toBe(0)

    // Remote-only positive control: local has no tabs/pages, remote has one saved tab.
    let remoteOnlyReads = 0
    const remoteOnlySource = {
      getWorkspaceSessionHostIds: () => ['local', 'ssh:box-1'] as const,
      getWorkspaceSession: (hostId?: string | null) => {
        if (hostId !== 'local') {
          remoteOnlyReads += 1
          return sshSession
        }
        return emptySession
      }
    }
    expect(collectBackendBrowserStartupState(remoteOnlySource)).toEqual({
      hasSavedBrowserTabs: true,
      restoredLocalTabSessions: []
    })
    expect(hasSavedBrowserTabs(remoteOnlySource)).toBe(true)
    expect(remoteOnlyReads).toBe(2)
  })
})
