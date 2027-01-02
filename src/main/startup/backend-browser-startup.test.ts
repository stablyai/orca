import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { backendTeamRulesSchema } from '#shared/backend/backend-team-rules-contract'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import {
  ORCA_CLOUD_TEAM_POLICY_FLAGS as FLAGS,
  ORCA_CLOUD_TEAM_SETTINGS as TEAM
} from '#shared/orca-profiles/orca-cloud-team-policy'
import {
  createDefaultLocalOrcaProfile,
  type OrcaProfileSummary
} from '#shared/orca-profiles/orca-profiles'
import {
  DESKTOP_SECRETS_UNSEAL_METHOD as UNSEAL_METHOD,
  DesktopSecretsUnsealParamsSchema as UnsealParamsSchema
} from '#shared/backend/desktop-secrets-contract'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import type { GlobalSettings } from '#shared/settings/global-settings-types'
import {
  assertTeamAllowsBrowserRpc as checkRpc,
  assertTeamAllowsBrowserUse as checkUse,
  setAgentBrowserUseEnabledResolver as setResolver
} from '../browser/browser-team-policy'
import {
  isBrowserExtensionSupportEnabled,
  setBrowserExtensionSupportEnabled
} from '../browser/extensions/browser-extension-support'
import { createDetachedNativeSettingsProjection } from '../core-desktop/native-settings-projection'
import { prepareDesktopBackendBrowserHost } from '../backend/backend-browser-startup'
import { installBackendTeamRulesFeed } from '../backend/backend-team-rules-feed'
import { DesktopBackendSecretStore } from '../backend/desktop-backend-secret-store'
import {
  areActiveTeamCapabilitiesKnown,
  getActiveTeamRules,
  initializeActiveTeamProfile,
  isActiveTeamSessionUnreadable,
  observeActiveTeamProfile,
  observeActiveTeamSession
} from '../orca-profiles/cloud-auth/active-team-capabilities'
import { initializeTeamCapabilities } from '../orca-profiles/cloud-auth/initialize-team-capabilities'
import { getOrcaCloudSessionPath } from '../orca-profiles/cloud-session/profile-cloud-session-store'
import {
  applyBackendTeamRules,
  resetBackendTeamCapabilities,
  startBackendTeamCapabilities,
  whenBackendTeamCapabilitiesReady
} from './backend-team-capabilities'
import { startBackendBrowserStartup } from './backend-browser-startup'

type Hub = {
  initializeBrowserSessionsForApp: (o: {
    listLocalSshTargetIds: () => Promise<string[]>
  }) => Promise<void>
  browserSiteDisplayController: { followZoomSettings: (s: unknown) => void }
  browserManager: { setSiteDisplayController: (c: unknown) => void }
  whenBrowserSessionsReadyForRestoredTabsFromHints: (h: unknown) => Promise<void>
}
type HubConfig = { orcaProfileId: string; start: (hub: Hub) => Promise<void> }

const mocks = vi.hoisted(() => ({
  getPath: vi.fn<() => string>(),
  loadedHub: vi.fn<() => Hub | null>(() => null),
  configureHub: vi.fn<(config: HubConfig) => void>(),
  loadHub: vi.fn()
}))

vi.mock('electron', () => ({
  app: { getPath: mocks.getPath },
  ipcMain: { removeHandler: vi.fn(), handle: vi.fn() }
}))
vi.mock('../browser/hub/browser-hub-loader', () => ({
  browserHubNeededFromLocalFiles: async () => false,
  whenBrowserHubLoaded: vi.fn(),
  configureBrowserHubStartup: (c: HubConfig) => mocks.configureHub(c),
  getLoadedBrowserHub: mocks.loadedHub,
  isBrowserHubLoading: () => false,
  loadBrowserHub: () => mocks.loadHub()
}))
vi.mock('../browser/routing/partitions/browser-route-partition-files', () => ({
  BINDING_FILE_NAME: 'browser-route-partition-bindings.json',
  hasBrowserRoutePartitionMaintenance: async () => false
}))
vi.mock('../orca-profiles/profile-storage-paths', () => ({
  getOrcaProfileDirectory: (id: string, dir: string) => join(dir, 'profiles', id),
  getOrcaProfileBrowserSessionMetaFile: (id: string) => `/tmp/orca-test/profiles/${id}/meta.json`
}))

const AGENT = { kind: 'local-cli' as const }
const HUMAN = { kind: 'desktop' as const }
const NOW = 1_700_000_000_000
const SEAL_KEY = randomBytes(32)
const flush = () => new Promise<void>((resolve) => setImmediate(resolve))
const startupState = (id: string) => ({
  hasSavedBrowserTabs: true,
  restoredLocalTabSessions: [{ sessionProfileId: id }]
})

const seal = (plain: string): Buffer => {
  const iv = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', SEAL_KEY, iv)
  const body = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final()])
  return Buffer.concat([iv, cipher.getAuthTag(), body])
}
const unseal = (buf: Buffer): string => {
  const decipher = createDecipheriv('aes-256-gcm', SEAL_KEY, buf.subarray(0, 12))
  decipher.setAuthTag(buf.subarray(12, 28))
  return Buffer.concat([decipher.update(buf.subarray(28)), decipher.final()]).toString('utf8')
}

const cloudProfile = (id: string, orgId: string): OrcaProfileSummary => ({
  ...createDefaultLocalOrcaProfile(1),
  id,
  kind: 'cloud-linked',
  cloud: {
    cloudProfileId: `cp-${id}`,
    userId: `u-${id}`,
    email: `${id}@example.invalid`,
    activeOrgId: orgId,
    linkedAt: 1
  }
})

async function writeSession(
  dir: string,
  profile: OrcaProfileSummary,
  flags: Record<string, boolean>,
  orgIds?: string[]
): Promise<void> {
  const path = getOrcaCloudSessionPath(profile.id, dir)
  await mkdir(dirname(path), { recursive: true })
  const payload = JSON.stringify({
    accessToken: 'at',
    refreshToken: 'rt',
    expiresAt: NOW + 60_000,
    identity: { userId: profile.cloud!.userId, cloudProfileId: profile.cloud!.cloudProfileId },
    capabilities: { flags, refreshedAt: NOW, ...(orgIds ? { teamPolicy: { orgIds } } : {}) }
  })
  await writeFile(
    path,
    JSON.stringify({
      version: 1,
      format: 'electron-safe-storage-v1',
      savedAt: NOW,
      ciphertext: seal(payload).toString('base64')
    })
  )
}

function setupMain(callRuntimeControl = vi.fn().mockRejectedValue(new Error('disconnected'))) {
  const settings = createDetachedNativeSettingsProjection('/tmp/home')
  const handle = startBackendBrowserStartup({
    orcaProfileId: 'default',
    profileDirectory: '/tmp/orca-test/profiles/default',
    nativeSettings: settings,
    backend: {
      callRuntimeControl,
      readRuntimeControl: callRuntimeControl,
      getConnectionState: () => ({
        connected: true,
        unavailable: false,
        phase: 'ready',
        incarnation: '1'
      }),
      onConnectionStateChanged: () => () => {}
    }
  })
  const hub: Hub = {
    initializeBrowserSessionsForApp: vi.fn(async () => {}),
    browserSiteDisplayController: { followZoomSettings: vi.fn() },
    browserManager: { setSiteDisplayController: vi.fn() },
    whenBrowserSessionsReadyForRestoredTabsFromHints: vi.fn(async () => {})
  }
  const startHub = () => mocks.configureHub.mock.calls.at(-1)![0].start(hub)
  return { settings, handle, hub, startHub }
}

afterEach(() => {
  _resetSecretStoreForTests()
  setResolver(null)
  resetBackendTeamCapabilities()
  vi.clearAllMocks()
})

describe('backend browser startup safety', () => {
  it('refuses agents while rules or settings are unknown in both processes without blocking people', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-team-start-'))
    try {
      const enabled = { ...getDefaultSettings('/tmp/home'), agentBrowserUseEnabled: true }
      const profile = cloudProfile('linked', 'org-x')

      const cleanups: (() => void)[] = []
      const host = prepareDesktopBackendBrowserHost((c) => {
        cleanups.push(() => void c({ failed: false }))
      })
      expect(() => checkRpc('browser.goto', HUMAN)).not.toThrow()
      expect(() => checkRpc('browser.navigate', AGENT)).toThrow(/turned off/)
      initializeActiveTeamProfile(root, profile)
      host.bindStore({ getSettings: () => enabled })
      expect(() => checkRpc('browser.navigate', AGENT)).toThrow(/turned off/)
      const session = { capabilities: { flags: {}, refreshedAt: NOW } }
      observeActiveTeamSession(root, profile.id, session)
      expect(() => checkRpc('browser.navigate', AGENT)).not.toThrow()
      observeActiveTeamSession(root, profile.id, undefined)
      expect(() => checkRpc('browser.navigate', AGENT)).not.toThrow()
      cleanups.toReversed().forEach((fn) => fn())

      const first = setupMain()
      await startBackendTeamCapabilities(root, profile)
      first.settings.applySettings(enabled)
      first.handle.onSettingsSnapshot(enabled)
      await first.startHub()
      expect(await whenBackendTeamCapabilitiesReady()).toBe('unknown')
      expect(() => checkRpc('browser.goto', HUMAN)).not.toThrow()
      expect(() => checkUse()).toThrow(/turned off/)
      applyBackendTeamRules({
        op: 'teamRules',
        profile: createDefaultLocalOrcaProfile(1),
        session: null
      })
      expect(() => checkUse()).toThrow(/turned off/)
      applyBackendTeamRules(
        backendTeamRulesSchema.parse({
          op: 'teamRules',
          profile,
          session: {
            capabilities: {
              ...session.capabilities,
              teamPolicy: { orgIds: ['org-x'], disableUpdates: 'invalid' }
            }
          }
        })
      )
      expect(() => checkUse()).toThrow(/turned off/)
      applyBackendTeamRules({ op: 'teamRules', profile, session })
      expect(() => checkUse()).not.toThrow()
      first.handle.dispose()

      const second = setupMain()
      await startBackendTeamCapabilities(root, createDefaultLocalOrcaProfile(1))
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Malformed empty snapshot.
      second.handle.onSettingsSnapshot({} as GlobalSettings)
      second.settings.applySettings(enabled)
      expect(() => checkUse()).toThrow(/turned off/)
      second.handle.onSettingsSnapshot(enabled)
      expect(() => checkUse()).not.toThrow()
      second.handle.onBackendConnectionChanged(false)
      expect(() => checkUse()).toThrow(/turned off/)
      second.handle.dispose()
    } finally {
      await rm(root, { recursive: true, force: true })
    }
  })

  it('respects a team denial during extension discovery and a later allow', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-team-extensions-'))
    const profile = cloudProfile('extensions', 'org-x')
    const { handle, hub, startHub } = setupMain()
    const allow = (enabled: boolean) =>
      applyBackendTeamRules({
        op: 'teamRules',
        profile,
        session: {
          capabilities: {
            flags: { [TEAM]: true, [FLAGS.browserExtensions]: enabled },
            teamPolicy: { orgIds: ['org-x'] },
            refreshedAt: NOW
          }
        }
      })
    try {
      await startBackendTeamCapabilities(root, profile)
      await whenBackendTeamCapabilitiesReady()
      allow(true)
      handle.onSettingsSnapshot({ browserExtensionsEnabled: true })
      mocks.getPath.mockReturnValue(root).mockImplementationOnce(() => {
        queueMicrotask(() => allow(false))
        return root
      })
      await startHub()
      expect(isBrowserExtensionSupportEnabled()).toBe(false)
      mocks.loadedHub.mockReturnValue(hub)
      mocks.loadHub.mockResolvedValue(hub)
      allow(true)
      await vi.waitFor(() => expect(isBrowserExtensionSupportEnabled()).toBe(true))
      allow(false)
      expect(isBrowserExtensionSupportEnabled()).toBe(false)
    } finally {
      handle.dispose()
      mocks.loadedHub.mockReturnValue(null)
      setBrowserExtensionSupportEnabled(false)
      await rm(root, { recursive: true, force: true })
    }
  })

  it('reads sealed team sessions over the backend secret store', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-team-rules-'))
    try {
      const formats: (string | undefined)[] = []
      const status = {
        encryptionAvailable: false,
        electronSyncAvailable: true,
        protectionGap: null,
        sealing: { kind: 'os-keychain' as const },
        mockKeychain: false
      }
      setSecretStore(
        new DesktopBackendSecretStore(async (method, params) => {
          expect(method).toBe(UNSEAL_METHOD)
          const parsed = UnsealParamsSchema.parse(params)
          formats.push(parsed.format)
          return {
            plaintext: unseal(Buffer.from(parsed.ciphertext, 'base64')),
            shouldReEncrypt: false
          }
        }, status)
      )
      setResolver(() => true)

      const governed = cloudProfile('governed', 'org-1')
      const openTeam = cloudProfile('open', 'org-2')
      await writeSession(dir, governed, { [TEAM]: true, [FLAGS.browserUse]: false }, ['org-1'])
      await writeSession(dir, openTeam, {})

      expect(await initializeTeamCapabilities(dir, governed)).toBe('known')
      expect(() => checkUse()).toThrow(/turned off by your team/)
      expect(() => checkRpc('browser.goto', HUMAN)).not.toThrow()
      expect(await initializeTeamCapabilities(dir, openTeam)).toBe('known')
      expect(() => checkUse()).not.toThrow()
      expect(formats).toEqual(['electron-sync', 'electron-sync'])
      expect(await initializeTeamCapabilities(dir, createDefaultLocalOrcaProfile(1))).toBe('known')
      const missing = cloudProfile('missing', 'org-x')
      expect(await initializeTeamCapabilities(dir, missing)).toBe('unknown')
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('rejects SSH cookie sweep on lost backend, drops stale startup-state replies, and warms connected replies', async () => {
    const stale = Promise.withResolvers<unknown>()
    const live = Promise.withResolvers<unknown>()
    let calls = 0
    const replies: Record<string, () => Promise<unknown>> = {
      listLocalSshTargetIds: () => Promise.reject(new Error('backend disconnected')),
      getBrowserStartupState: () => (++calls === 1 ? stale.promise : live.promise)
    }
    const callControl = vi.fn().mockImplementation((_m, p: { args?: { call?: string }[] }) => {
      const name = p?.args?.[0]?.call
      return name && Object.hasOwn(replies, name) ? replies[name]() : Promise.resolve(null)
    })

    const { handle, hub, startHub } = setupMain(callControl)
    mocks.loadHub.mockResolvedValue(hub)
    await startHub()
    const initOpts = vi.mocked(hub.initializeBrowserSessionsForApp).mock.calls[0]![0]
    await expect(initOpts.listLocalSshTargetIds()).rejects.toThrow('backend disconnected')

    handle.onBackendConnectionChanged(true)
    handle.onBackendConnectionChanged(false)
    stale.resolve(startupState('stale'))
    await flush()
    expect(mocks.loadHub).not.toHaveBeenCalled()

    handle.onBackendConnectionChanged(true)
    live.resolve(startupState('live'))
    await flush()
    expect(mocks.loadHub).toHaveBeenCalledTimes(1)
    expect(hub.whenBrowserSessionsReadyForRestoredTabsFromHints).toHaveBeenCalledWith([
      { sessionProfileId: 'live' }
    ])
    handle.dispose()
  })

  it('lists all persisted SSH targets including recipe hosts so profile deletion clears only that profile', async () => {
    const dir = await mkdtemp(join(tmpdir(), 'orca-ssh-profile-delete-'))
    const { configureBrowserRoutePartitionBindingsForOrcaProfile } =
      await import('../browser/routing/partitions/browser-route-partition-binding-runtime')
    const { bindLocalSshBrowserPartitionFor, boundLocalSshBrowserPartitionsForProfile } =
      await import('../browser/routing/local-host-partitions/local-ssh-browser-partition-bindings')
    const { browserSshTargetIds } =
      await import('../browser/routing/local-host-partitions/local-ssh-browser-targets')
    try {
      mocks.getPath.mockReturnValue(dir)
      configureBrowserRoutePartitionBindingsForOrcaProfile({
        orcaProfileId: 'default',
        profileDirectory: dir
      })
      const callControl = vi
        .fn()
        .mockImplementation(async (_m, p: { args?: { call?: string }[] }) =>
          p?.args?.[0]?.call === 'listLocalSshTargetIds'
            ? ['ssh-manual-1', 'ssh-runtime-recipe-1']
            : null
        )
      const { handle, startHub } = setupMain(callControl)
      await startHub()
      const aManual = bindLocalSshBrowserPartitionFor('default', 'ssh-manual-1', 'profile-a')
      const aRecipe = bindLocalSshBrowserPartitionFor(
        'default',
        'ssh-runtime-recipe-1',
        'profile-a'
      )
      const bManual = bindLocalSshBrowserPartitionFor('default', 'ssh-manual-1', 'profile-b')
      const bRecipe = bindLocalSshBrowserPartitionFor(
        'default',
        'ssh-runtime-recipe-1',
        'profile-b'
      )
      const targetIds = await browserSshTargetIds()
      expect(targetIds).toEqual(['ssh-manual-1', 'ssh-runtime-recipe-1'])
      const deleted = boundLocalSshBrowserPartitionsForProfile(targetIds, 'profile-a')
      expect(deleted.sort()).toEqual([aManual.partition, aRecipe.partition].sort())
      expect(deleted).not.toContain(bManual.partition)
      expect(deleted).not.toContain(bRecipe.partition)
      handle.dispose()
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  it('keeps unreadable saved sign-in unknown after rules were known and propagates unreadable to desktop', async () => {
    const root = await mkdtemp(join(tmpdir(), 'orca-team-unreadable-'))
    const profile = cloudProfile('locked', 'org-1')
    const governed = {
      identity: { userId: profile.cloud!.userId, cloudProfileId: profile.cloud!.cloudProfileId },
      capabilities: {
        flags: { [TEAM]: true, [FLAGS.browserUse]: false },
        teamPolicy: { orgIds: ['org-1'] },
        refreshedAt: NOW
      }
    }
    const enabled = { ...getDefaultSettings('/tmp/home'), agentBrowserUseEnabled: true }
    const pushed: unknown[] = []
    let stopFeed: (() => void) | undefined
    const cleanups: (() => void)[] = []
    try {
      const host = prepareDesktopBackendBrowserHost((c) => {
        cleanups.push(() => void c({ failed: false }))
      })
      host.bindStore({ getSettings: () => enabled })
      const finish = initializeActiveTeamProfile(root, profile)
      stopFeed = installBackendTeamRulesFeed(async (rules) => {
        pushed.push(rules)
      })
      finish(undefined, true)
      expect(areActiveTeamCapabilitiesKnown()).toBe(false)
      expect(isActiveTeamSessionUnreadable()).toBe(true)
      expect(getActiveTeamRules()).toBeUndefined()
      expect(() => checkRpc('browser.navigate', AGENT)).toThrow(/turned off/)

      observeActiveTeamSession(root, profile.id, governed)
      await flush()
      expect(areActiveTeamCapabilitiesKnown()).toBe(true)
      expect(() => checkRpc('browser.navigate', AGENT)).toThrow(/turned off by your team/)

      // Account change undone while saved sign-in is unreadable: rules must become unknown again.
      observeActiveTeamSession(root, profile.id, undefined, true)
      await flush()
      expect(isActiveTeamSessionUnreadable()).toBe(true)
      expect(areActiveTeamCapabilitiesKnown()).toBe(false)
      expect(getActiveTeamRules()).toBeUndefined()
      expect(() => checkRpc('browser.navigate', AGENT)).toThrow(/turned off/)
      const unreadablePush = backendTeamRulesSchema.parse(pushed.at(-1))
      expect(unreadablePush).toMatchObject({ op: 'teamRules', session: null, unreadable: true })

      // Desktop receiving the unreadable update after a known session also stays fail-closed.
      stopFeed()
      stopFeed = undefined
      cleanups
        .splice(0)
        .toReversed()
        .forEach((fn) => fn())
      const main = setupMain()
      await startBackendTeamCapabilities(root, profile)
      main.settings.applySettings(enabled)
      main.handle.onSettingsSnapshot(enabled)
      applyBackendTeamRules({
        op: 'teamRules',
        profile,
        session: { capabilities: { flags: {}, refreshedAt: NOW } }
      })
      expect(() => checkUse()).not.toThrow()
      applyBackendTeamRules(unreadablePush)
      expect(() => checkUse()).toThrow(/turned off/)

      // Key store unlocks and session returns, or user signs out: normal access resumes.
      applyBackendTeamRules({
        op: 'teamRules',
        profile,
        session: { capabilities: { flags: {}, refreshedAt: NOW } }
      })
      expect(() => checkUse()).not.toThrow()
      applyBackendTeamRules(unreadablePush)
      expect(() => checkUse()).toThrow(/turned off/)
      const local = { ...createDefaultLocalOrcaProfile(1), id: profile.id }
      observeActiveTeamProfile(root, local)
      observeActiveTeamSession(root, local.id, undefined)
      expect(areActiveTeamCapabilitiesKnown()).toBe(true)
      expect(isActiveTeamSessionUnreadable()).toBe(false)
      expect(() => checkUse()).not.toThrow()
      main.handle.dispose()
    } finally {
      stopFeed?.()
      cleanups.toReversed().forEach((fn) => fn())
      await rm(root, { recursive: true, force: true })
    }
  })
})
