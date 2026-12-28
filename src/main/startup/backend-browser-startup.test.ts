import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  ORCA_CLOUD_TEAM_POLICY_FLAGS,
  ORCA_CLOUD_TEAM_SETTINGS
} from '#shared/orca-profiles/orca-cloud-team-policy'
import {
  createDefaultLocalOrcaProfile,
  type OrcaProfileSummary
} from '#shared/orca-profiles/orca-profiles'
import {
  DESKTOP_SECRETS_UNSEAL_METHOD,
  DesktopSecretsUnsealParamsSchema
} from '#shared/backend/desktop-secrets-contract'
import {
  _resetSecretStoreForTests,
  setSecretStore,
  type SecretStore
} from '#shared/secure-storage/secret-store'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  assertTeamAllowsBrowserRpc,
  assertTeamAllowsBrowserUse,
  ensureAgentBrowserPolicyReady,
  ensureTeamAllowsBrowserRpcReady,
  setAgentBrowserUseEnabledResolver
} from '../browser/browser-team-policy'
import { hasSavedBrowserTabs } from '../browser/sessions/saved-browser-tab-sessions'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import {
  collectBackendBrowserStartupState,
  prepareDesktopBackendBrowserHost
} from '../backend/backend-browser-startup'
import { DesktopBackendSecretStore } from '../backend/desktop-backend-secret-store'
import {
  createTeamCapabilitiesTracker,
  initializeTeamCapabilities,
  type TeamCapabilitiesLoadStatus
} from '../orca-profiles/cloud-auth/initialize-team-capabilities'
import type * as InitializeTeamCapabilitiesModule from '../orca-profiles/cloud-auth/initialize-team-capabilities'
import {
  getOrcaCloudSessionPath,
  type OrcaCloudSession
} from '../orca-profiles/cloud-session/profile-cloud-session-store'
import type * as ProfileStoragePathsModule from '../orca-profiles/profile-storage-paths'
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
    ...actual,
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

vi.mock('../orca-profiles/profile-storage-paths', async (importOriginal) => {
  const actual = await importOriginal<typeof ProfileStoragePathsModule>()
  return {
    ...actual,
    getOrcaProfileBrowserSessionMetaFile: (profileId: string) =>
      `/tmp/orca-test/profiles/${profileId}/browser-session-meta.json`
  }
})

const AGENT_CALLER = { kind: 'local-cli' as const }
const HUMAN_CALLER = { kind: 'desktop' as const }
const FIXED_NOW = 1_700_000_000_000

function flushMacrotask(): Promise<void> {
  return new Promise((resolve) => setImmediate(resolve))
}

function createRealAesCipher() {
  const key = randomBytes(32)
  return {
    encrypt(plainText: string): Buffer {
      const iv = randomBytes(12)
      const cipher = createCipheriv('aes-256-gcm', key, iv)
      const body = Buffer.concat([cipher.update(plainText, 'utf8'), cipher.final()])
      return Buffer.concat([iv, cipher.getAuthTag(), body])
    },
    decrypt(sealed: Buffer): string {
      const iv = sealed.subarray(0, 12)
      const tag = sealed.subarray(12, 28)
      const body = sealed.subarray(28)
      const decipher = createDecipheriv('aes-256-gcm', key, iv)
      decipher.setAuthTag(tag)
      return Buffer.concat([decipher.update(body), decipher.final()]).toString('utf8')
    }
  }
}

async function writeSealedSession(
  userDataPath: string,
  profileId: string,
  session: OrcaCloudSession,
  encrypt: (plainText: string) => Buffer
): Promise<void> {
  const sessionPath = getOrcaCloudSessionPath(profileId, userDataPath)
  await mkdir(dirname(sessionPath), { recursive: true })
  await writeFile(
    sessionPath,
    JSON.stringify({
      version: 1,
      format: 'electron-safe-storage-v1',
      savedAt: FIXED_NOW,
      ciphertext: encrypt(JSON.stringify(session)).toString('base64')
    })
  )
}

function makeCloudProfile(id: string, orgId: string): OrcaProfileSummary {
  return {
    ...createDefaultLocalOrcaProfile(1),
    id,
    kind: 'cloud-linked',
    cloud: {
      cloudProfileId: `cp-${id}`,
      userId: `user-${id}`,
      email: `${id}@example.invalid`,
      activeOrgId: orgId,
      linkedAt: 1
    }
  }
}

afterEach(() => {
  mocks.useActualTeamCapabilities = false
  _resetSecretStoreForTests()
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

  it('keeps backend browser policy fail-closed on unknown team rules, recovers on agent retry one attempt at a time, and blocks stray providers', async () => {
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
    const retryDeferred = Promise.withResolvers<TeamCapabilitiesLoadStatus>()
    const load = vi
      .fn<() => Promise<TeamCapabilitiesLoadStatus>>()
      .mockResolvedValueOnce('unknown')
      .mockImplementationOnce(() => retryDeferred.promise)
    const teamCapabilities = createTeamCapabilitiesTracker(load)
    expect(await teamCapabilities.start('/tmp/orca-test', createDefaultLocalOrcaProfile(1))).toBe(
      'unknown'
    )

    // Unknown stored team rules refuse agents even with the local switch on, while allowing people without delay.
    let enabled: boolean | undefined = true
    backendBrowser.bindStore(
      { getSettings: () => ({ ...defaults, agentBrowserUseEnabled: enabled }) },
      { teamCapabilities }
    )
    expect(ensureTeamAllowsBrowserRpcReady('browser.goto', HUMAN_CALLER)).toBeNull()
    expect(() => assertTeamAllowsBrowserRpc('browser.goto', HUMAN_CALLER)).not.toThrow()
    expect(load).toHaveBeenCalledTimes(1)
    expect(() => assertTeamAllowsBrowserRpc('browser.navigate', AGENT_CALLER)).toThrow(
      /Agent Browser Use is turned off/
    )

    // Concurrent agent needs share one retry attempt; human browsing is never held up while it runs.
    const firstRetry = ensureTeamAllowsBrowserRpcReady('browser.navigate', AGENT_CALLER)
    const secondRetry = ensureTeamAllowsBrowserRpcReady('browser.snapshot', AGENT_CALLER)
    expect(firstRetry).not.toBeNull()
    expect(secondRetry).toBe(firstRetry)
    expect(load).toHaveBeenCalledTimes(2)
    expect(ensureTeamAllowsBrowserRpcReady('browser.goto', HUMAN_CALLER)).toBeNull()
    expect(() => assertTeamAllowsBrowserRpc('browser.goto', HUMAN_CALLER)).not.toThrow()
    expect(() => assertTeamAllowsBrowserRpc('browser.navigate', AGENT_CALLER)).toThrow(
      /Agent Browser Use is turned off/
    )

    retryDeferred.resolve('known')
    await firstRetry
    expect(ensureTeamAllowsBrowserRpcReady('browser.navigate', AGENT_CALLER)).toBeNull()
    expect(() => assertTeamAllowsBrowserRpc('browser.navigate', AGENT_CALLER)).not.toThrow()
    expect(load).toHaveBeenCalledTimes(2)

    // Missing or false switch still refuses agents once team rules are known.
    enabled = undefined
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
    expect(ensureTeamAllowsBrowserRpcReady('browser.navigate', AGENT_CALLER)).toBeNull()
    expect(() => assertTeamAllowsBrowserRpc('browser.navigate', AGENT_CALLER)).not.toThrow()
  })

  it('recovers unknown team rules in main after the browser hub has loaded, one attempt at a time, without holding up manual browsing', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    try {
      const recoveryDeferred = Promise.withResolvers<TeamCapabilitiesLoadStatus>()
      mocks.initializeTeamCapabilities
        .mockRejectedValueOnce(new Error('disk unreadable'))
        .mockResolvedValueOnce('unknown')
        .mockImplementationOnce(() => recoveryDeferred.promise)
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

      // One-time hub start retries once (still unknown here); hub still finishes loading for manual browsing.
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

      // After the hub is cached, manual browsing never triggers a retry or waits; concurrent agent needs share one retry.
      expect(ensureTeamAllowsBrowserRpcReady('browser.goto', HUMAN_CALLER)).toBeNull()
      expect(() => assertTeamAllowsBrowserRpc('browser.goto', HUMAN_CALLER)).not.toThrow()
      expect(mocks.initializeTeamCapabilities).toHaveBeenCalledTimes(2)

      const firstNeed = ensureAgentBrowserPolicyReady()
      const secondNeed = ensureAgentBrowserPolicyReady()
      expect(firstNeed).not.toBeNull()
      expect(secondNeed).toBe(firstNeed)
      expect(mocks.initializeTeamCapabilities).toHaveBeenCalledTimes(3)
      expect(() => assertTeamAllowsBrowserUse()).toThrow(/Agent Browser Use is turned off/)
      expect(ensureTeamAllowsBrowserRpcReady('browser.goto', HUMAN_CALLER)).toBeNull()

      recoveryDeferred.resolve('known')
      expect(await firstNeed).toBe('known')
      expect(areBackendTeamCapabilitiesKnown()).toBe(true)
      expect(() => assertTeamAllowsBrowserUse()).not.toThrow()
      expect(ensureAgentBrowserPolicyReady()).toBeNull()
      expect(mocks.initializeTeamCapabilities).toHaveBeenCalledTimes(3)

      handle.dispose()
    } finally {
      warnSpy.mockRestore()
    }
  })

  it('unseals stored team sessions over the backend secret store and recognizes teams with rules, teams without rules, and local profiles', async () => {
    mocks.useActualTeamCapabilities = true
    const dir = await mkdtemp(join(tmpdir(), 'orca-team-rules-'))
    try {
      const aes = createRealAesCipher()
      const unsealFormats: (string | undefined)[] = []
      const backendStore = new DesktopBackendSecretStore(
        async (method, params) => {
          expect(method).toBe(DESKTOP_SECRETS_UNSEAL_METHOD)
          const parsed = DesktopSecretsUnsealParamsSchema.parse(params)
          unsealFormats.push(parsed.format)
          return {
            plaintext: aes.decrypt(Buffer.from(parsed.ciphertext, 'base64')),
            shouldReEncrypt: false
          }
        },
        {
          // Matches Linux basic_text / async-unavailable where electronSyncAvailable is true.
          encryptionAvailable: false,
          electronSyncAvailable: true,
          protectionGap: null,
          sealing: { kind: 'os-keychain' },
          mockKeychain: false
        }
      )
      setSecretStore(backendStore)
      setAgentBrowserUseEnabledResolver(() => true)

      const baseLocal = createDefaultLocalOrcaProfile(1)
      const governedProfile = makeCloudProfile('team-with-rules', 'org-governed')
      await writeSealedSession(
        dir,
        governedProfile.id,
        {
          accessToken: 'at-1',
          refreshToken: 'rt-1',
          expiresAt: FIXED_NOW + 60_000,
          identity: { userId: 'user-team-with-rules', cloudProfileId: 'cp-team-with-rules' },
          organizations: [{ orgId: 'org-governed', name: 'Governed Team' }],
          capabilities: {
            flags: {
              [ORCA_CLOUD_TEAM_SETTINGS]: true,
              [ORCA_CLOUD_TEAM_POLICY_FLAGS.browserUse]: false
            },
            refreshedAt: FIXED_NOW,
            teamPolicy: { orgIds: ['org-governed'] }
          }
        },
        aes.encrypt
      )

      const openTeamProfile = makeCloudProfile('team-without-rules', 'org-open')
      await writeSealedSession(
        dir,
        openTeamProfile.id,
        {
          accessToken: 'at-2',
          refreshToken: 'rt-2',
          expiresAt: FIXED_NOW + 60_000,
          identity: { userId: 'user-team-without-rules', cloudProfileId: 'cp-team-without-rules' },
          organizations: [{ orgId: 'org-open', name: 'Open Team' }],
          capabilities: { flags: {}, refreshedAt: FIXED_NOW }
        },
        aes.encrypt
      )

      // Team with blocking rules: known over DesktopBackendSecretStore and blocks agents, not humans.
      expect(await initializeTeamCapabilities(dir, governedProfile)).toBe('known')
      expect(() => assertTeamAllowsBrowserUse()).toThrow(/Browser Use is turned off by your team/)
      expect(() => assertTeamAllowsBrowserRpc('browser.goto', HUMAN_CALLER)).not.toThrow()

      // Team without rules: known over DesktopBackendSecretStore and allows agents.
      expect(await initializeTeamCapabilities(dir, openTeamProfile)).toBe('known')
      expect(() => assertTeamAllowsBrowserUse()).not.toThrow()
      expect(unsealFormats).toEqual(['electron-sync', 'electron-sync'])

      // Local profile: known without reading any stored session.
      expect(await initializeTeamCapabilities(dir, baseLocal)).toBe('known')
      expect(unsealFormats).toHaveLength(2)
      expect(() => assertTeamAllowsBrowserUse()).not.toThrow()

      // Cloud profile whose session file is missing remains unknown.
      expect(
        await initializeTeamCapabilities(dir, makeCloudProfile('cloud-missing', 'org-x'))
      ).toBe('unknown')

      // Normal-mode sync-only secret store keeps direct synchronous decryptString.
      const syncDecrypt = vi.fn((cipher: Buffer) => aes.decrypt(cipher))
      const syncStore: SecretStore = {
        isEncryptionAvailable: () => true,
        encryptString: aes.encrypt,
        decryptString: syncDecrypt,
        describeProtectionGap: () => null,
        describeSealing: () => ({ kind: 'os-keychain' })
      }
      setSecretStore(syncStore)
      expect(await initializeTeamCapabilities(dir, governedProfile)).toBe('known')
      expect(syncDecrypt).toHaveBeenCalledTimes(1)
      expect(() => assertTeamAllowsBrowserUse()).toThrow(/Browser Use is turned off by your team/)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('waits for team capabilities before initializing sessions, drops stale startup-state replies across disconnect, and warms on connected replies', async () => {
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

    const staleStartupDeferred = Promise.withResolvers<unknown>()
    const connectedStartupDeferred = Promise.withResolvers<unknown>()
    let startupStateCalls = 0
    const callRuntimeControl = vi
      .fn()
      .mockImplementation((_method, params: { args?: { call?: string }[] }) => {
        const call = params?.args?.[0]?.call
        if (call === 'listLocalSshTargetIds') {
          return Promise.reject(new Error('backend disconnected'))
        }
        if (call === 'getBrowserStartupState') {
          startupStateCalls += 1
          return startupStateCalls === 1
            ? staleStartupDeferred.promise
            : connectedStartupDeferred.promise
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
      whenBrowserSessionsReadyForRestoredTabsFromHints: vi.fn(async () => {})
    }
    mocks.loadBrowserHub.mockResolvedValue(fakeHub)

    const startPromise = hubConfig!.start(fakeHub)
    await Promise.resolve()
    expect(fakeHub.initializeBrowserSessionsForApp).not.toHaveBeenCalled()
    teamDeferred.resolve('known')
    await startPromise
    expect(order).toEqual(['team-capabilities', 'browser-sessions'])
    await expect(capturedListSshTargets!()).rejects.toThrow('backend disconnected')

    // Disconnected stale reply: drain the full async consumer chain BEFORE dispose so generation checks are truly exercised.
    handle.onBackendConnectionChanged(true)
    handle.onBackendConnectionChanged(false)
    staleStartupDeferred.resolve({
      hasSavedBrowserTabs: true,
      restoredLocalTabSessions: [{ sessionProfileId: 'profile-a' }]
    })
    await flushMacrotask()
    expect(mocks.loadBrowserHub).not.toHaveBeenCalled()

    // Connected reply: reaches loadBrowserHub and warms restored tab sessions.
    handle.onBackendConnectionChanged(true)
    connectedStartupDeferred.resolve({
      hasSavedBrowserTabs: true,
      restoredLocalTabSessions: [{ sessionProfileId: 'profile-b' }]
    })
    await flushMacrotask()
    expect(mocks.loadBrowserHub).toHaveBeenCalledTimes(1)
    expect(fakeHub.whenBrowserSessionsReadyForRestoredTabsFromHints).toHaveBeenCalledWith([
      { sessionProfileId: 'profile-b' }
    ])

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
