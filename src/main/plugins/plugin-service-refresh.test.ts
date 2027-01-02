import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  getAppEnvironment,
  setAppEnvironment,
  type AppEnvironment
} from '#shared/app-lifecycle/app-environment'
import { createDefaultLocalOrcaProfile } from '#shared/orca-profiles/orca-profiles'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '#shared/orca-profiles/orca-cloud-team-policy'
import { getDefaultSettings } from '#shared/orca-profiles/constants'
import { _resetSecretStoreForTests, setSecretStore } from '#shared/secure-storage/secret-store'
import {
  commitBotToolOAuth,
  newBotToolCredentialId,
  readBotToolOAuth,
  useBotToolCredentialsRoot
} from '../bots/tools/bot-tool-credentials'
import { changeBotToolEntries } from '../bots/tools/bot-tools-file'
import { readHostEntries } from '../mcp-servers/mcp-host-list'
import { mcpHostListFolder } from '../mcp-servers/mcp-host-list-folder'
import { initializeActiveTeamProfile } from '../orca-profiles/cloud-auth/active-team-capabilities'
import { initOrcaProfilePaths } from '../orca-profiles/profile-storage-paths'
import { Store } from '../persistence/loading-store/store'
import {
  applyPluginConsent,
  applyPluginEnablement,
  revokePluginConsent
} from './activation/plugin-enablement'
import { installPluginMcpServerSync } from './contributions/plugin-mcp-server-sync'
import { discoverPlugins, isInvalidDiscoveredPlugin } from './discovery/plugin-discovery'
import { PluginService } from './plugin-service'
import type { PluginServiceOptions } from './plugin-service-options'
import { installTestPlugin, type InstalledTestPlugin } from './plugin-service.test-fixture'
import type { PluginRuntimeDelegate } from './workers/host-api/plugin-host-service-bindings'
import type * as DeclarativeContentIntegrity from './artifacts/plugin-declarative-content-integrity'

type VerificationHold = { entered: () => void; release: Promise<void> }

const declarativeVerification = vi.hoisted(() => {
  const state: { hold: VerificationHold | null } = { hold: null }
  return state
})

vi.mock('./artifacts/plugin-declarative-content-integrity', async (importOriginal) => {
  const actual = await importOriginal<typeof DeclarativeContentIntegrity>()
  return {
    ...actual,
    verifyDeclarativePluginContent: async (
      ...args: Parameters<typeof actual.verifyDeclarativePluginContent>
    ) => {
      const hold = declarativeVerification.hold
      if (hold) {
        declarativeVerification.hold = null
        hold.entered()
        await hold.release
      }
      return actual.verifyDeclarativePluginContent(...args)
    }
  }
})

// Each refresh is explicit here, so no watcher process starts for the development folders.
vi.mock('./development/plugin-dev-watcher', () => ({
  PluginDevWatcher: class {
    start() {}
    dispose() {}
    checkRootBindings = async () => null
  }
}))

const roots: string[] = []

const WORKER_PLUGIN_MANIFEST = {
  main: 'worker.js',
  contributes: { events: [{ on: 'agent.status.changed' }] },
  capabilities: [{ kind: 'storage:own' }, { kind: 'agent:read' }]
}

async function createUserDataPath(): Promise<string> {
  const userDataPath = await mkdtemp(join(tmpdir(), 'orca-plugin-refresh-'))
  roots.push(userDataPath)
  return userDataPath
}

function installPlugin(
  userDataPath: string,
  id: string,
  options: { version?: string; workerBody?: string } = {}
): Promise<InstalledTestPlugin> {
  return installTestPlugin(
    userDataPath,
    { id, version: options.version ?? '1.0.0', ...WORKER_PLUGIN_MANIFEST },
    { 'worker.js': options.workerBody ?? 'export default async function () {}' }
  )
}

function createService(
  userDataPath: string,
  overrides: Partial<PluginServiceOptions>
): PluginService {
  const service = new PluginService({
    userDataPath,
    hostVersion: '1.4.0',
    isPluginSystemEnabled: () => true,
    getDisabledPlugins: () => [],
    getPluginConsents: () => ({}),
    getDevPluginPaths: () => [],
    ...overrides
  })
  service.setRuntimeDelegate(createRuntimeDelegate())
  return service
}

async function createApprovedService(
  overrides: (alpha: InstalledTestPlugin) => Partial<PluginServiceOptions> = () => ({})
): Promise<{ service: PluginService; alpha: InstalledTestPlugin }> {
  const userDataPath = await createUserDataPath()
  const alpha = await installPlugin(userDataPath, 'alpha')
  const service = createService(userDataPath, {
    getPluginConsents: () => ({ [alpha.pluginKey]: alpha.consentFingerprint }),
    ...overrides(alpha)
  })
  await service.initialize()
  return { service, alpha }
}

function storageGet(service: PluginService, pluginKey: string) {
  return service.executeHostCall(pluginKey, 'storage.get', { key: 'x' }, 'worker')
}

function createRuntimeDelegate(): PluginRuntimeDelegate {
  return {
    resolveActiveWorktreeContext: async () => null,
    listTerminals: async () => ({ terminals: [] }),
    sendTerminal: async () => ({ accepted: false }),
    dispatchPluginNotification: async () => ({ delivered: true })
  }
}

function pauseNextContentPackReconcile(service: PluginService): {
  entered: Promise<void>
  release: () => void
} {
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  const original = service.contentPacks.reconcile.bind(service.contentPacks)
  let paused = false
  vi.spyOn(service.contentPacks, 'reconcile').mockImplementation(async (...args) => {
    if (!paused) {
      paused = true
      entered.resolve()
      await gate.promise
    }
    return original(...args)
  })
  return { entered: entered.promise, release: gate.resolve }
}

/** Pauses inside content verification, after reconcile has cleared the previous content errors. */
function pauseNextDeclarativeVerification(): { entered: Promise<void>; release: () => void } {
  const entered = Promise.withResolvers<void>()
  const gate = Promise.withResolvers<void>()
  declarativeVerification.hold = { entered: entered.resolve, release: gate.promise }
  return { entered: entered.promise, release: gate.resolve }
}

afterEach(async () => {
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('PluginService refresh approval continuity', () => {
  it('holds newly discovered and updated plugins unapproved until reconciliation completes', async () => {
    const userDataPath = await createUserDataPath()
    const alpha = await installPlugin(userDataPath, 'alpha')
    const consents: Record<string, string> = { [alpha.pluginKey]: alpha.consentFingerprint }
    const service = createService(userDataPath, {
      getPluginConsents: () => ({ ...consents })
    })
    await service.initialize()

    // Install a new plugin (bravo) and upgrade alpha to a new revision.
    const alphaV2 = await installPlugin(userDataPath, 'alpha', {
      version: '2.0.0',
      workerBody: 'export default async function () { return 2 }'
    })
    const bravo = await installPlugin(userDataPath, 'bravo')
    consents[alphaV2.pluginKey] = alphaV2.consentFingerprint
    consents[bravo.pluginKey] = bravo.consentFingerprint

    const { entered, release } = pauseNextContentPackReconcile(service)
    const refreshing = service.refresh()
    await entered
    try {
      for (const plugin of [alphaV2, bravo]) {
        expect(service.findValidPlugin(plugin.pluginKey)?.contentHash).toBe(plugin.contentHash)
        expect(await storageGet(service, plugin.pluginKey)).toMatchObject({
          ok: false,
          code: 'consent_required'
        })
      }
    } finally {
      release()
      await refreshing
    }
    try {
      for (const plugin of [alphaV2, bravo]) {
        expect(await storageGet(service, plugin.pluginKey)).toMatchObject({ ok: true })
      }
    } finally {
      await service.dispose()
    }
  })

  it('denies disabled, consent-revoked, and kill-listed plugins immediately mid-refresh', async () => {
    let enabled = true
    let disabled: string[] = []
    let consentRevoked = false
    let killed = false
    const { service, alpha } = await createApprovedService((installed) => ({
      isPluginSystemEnabled: () => enabled,
      getDisabledPlugins: () => disabled,
      getPluginConsents: () =>
        consentRevoked ? {} : { [installed.pluginKey]: installed.consentFingerprint },
      getPluginKillListEntry: (key) =>
        killed ? { pluginKey: key, reason: 'revoked in test' } : null
    }))

    const { entered, release } = pauseNextContentPackReconcile(service)
    const refreshing = service.refresh()
    await entered
    const expectDenied = async () => {
      expect(await storageGet(service, alpha.pluginKey)).toMatchObject({
        ok: false,
        code: 'consent_required'
      })
    }
    try {
      expect(await storageGet(service, alpha.pluginKey)).toMatchObject({ ok: true })

      disabled = [alpha.pluginKey]
      expect(service.wantsEvent('agent.status.changed')).toBe(false)
      await expectDenied()

      disabled = []
      consentRevoked = true
      await expectDenied()

      consentRevoked = false
      killed = true
      await expectDenied()

      killed = false
      enabled = false
      await expectDenied()
    } finally {
      release()
      await refreshing.catch(() => undefined)
      await service.dispose()
    }
  })

  // The files would change while the app goes, with nobody left to finish it.
  it('replaces no version when Orca quits while a chat post is under way', async () => {
    const { service, alpha } = await createApprovedService()
    const post = Promise.withResolvers<() => void>()
    const chat = { apps: [], connect: vi.fn(), holdPosts: () => post.promise }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: replacing reads only `chat`.
    vi.spyOn(service, 'runningWorker').mockReturnValue({ chat } as never)
    const replace = vi.fn(async () => undefined)
    const replaced = service.replaceVersion(alpha.pluginKey, replace)
    const quit = service.dispose()
    post.resolve(() => undefined)
    await expect(replaced).rejects.toThrow('quitting')
    await quit
    expect(replace).not.toHaveBeenCalled()
  })

  it('fails closed and clears cached revisions if contentPacks.reconcile() throws', async () => {
    const { service, alpha } = await createApprovedService()
    expect(await storageGet(service, alpha.pluginKey)).toMatchObject({ ok: true })

    vi.spyOn(service.contentPacks, 'reconcile').mockRejectedValueOnce(new Error('reconcile boom'))
    await expect(service.refresh()).rejects.toThrow('reconcile boom')
    try {
      expect(await storageGet(service, alpha.pluginKey)).toMatchObject({
        ok: false,
        code: 'consent_required'
      })
    } finally {
      await service.dispose()
    }
  })

  it('does not keep a plugin approved mid-refresh when consent arrived after verification began', async () => {
    const userDataPath = await createUserDataPath()
    const alpha = await installTestPlugin(
      userDataPath,
      { id: 'alpha', capabilities: [{ kind: 'storage:own' }] },
      {}
    )
    const bravo = await installPlugin(userDataPath, 'bravo')
    const consents: Record<string, string> = { [bravo.pluginKey]: bravo.consentFingerprint }
    const service = createService(userDataPath, { getPluginConsents: () => ({ ...consents }) })
    await service.initialize()

    const verifying = pauseNextDeclarativeVerification()
    const reconciling = service.reconcileActivationState()
    await verifying.entered
    consents[alpha.pluginKey] = alpha.consentFingerprint
    verifying.release()
    await reconciling

    const { entered, release } = pauseNextContentPackReconcile(service)
    const refreshing = service.refresh()
    await entered
    try {
      expect(service.findApprovedPlugin(alpha.pluginKey)).toBeNull()
    } finally {
      release()
      await refreshing
      await service.dispose()
    }
  })

  it('does not record an approval that was revoked while its content was verified', async () => {
    const userDataPath = await createUserDataPath()
    const { pluginKey, consentFingerprint } = await installPlugin(userDataPath, 'alpha')
    const store = new Store({ serializedState: '{}' })
    const pluginService = createService(userDataPath, {})
    await pluginService.initialize()
    try {
      const verifying = pauseNextDeclarativeVerification()
      const approving = applyPluginConsent({
        store,
        pluginService,
        pluginKey,
        reviewedFingerprint: consentFingerprint,
        decision: 'approve'
      })
      await verifying.entered
      await revokePluginConsent({ store, pluginService, pluginKey })()
      verifying.release()

      await expect(approving).rejects.toThrow('changed since its permissions were reviewed')
      expect(store.getSettings().pluginConsents).not.toHaveProperty([pluginKey])
    } finally {
      await pluginService.dispose()
    }
  })
})

describe('MCP servers of a development plugin whose folder breaks', () => {
  let environment: AppEnvironment
  let userDataPath: string
  let service: PluginService
  let stopSync: () => void
  let devPaths: string[]
  let disabled: string[]
  let consents: Record<string, string>
  let onWrite: () => void

  const folderOf = (id: string) => join(userDataPath, 'dev', id)
  const urlOf = (id: string) => `https://mcp.example.com/${id}`
  const breakManifest = (id: string) =>
    writeFile(join(folderOf(id), 'orca-plugin.json'), '{ "manifestVersion": 1 "id": "half-saved"')
  const nextWrite = () => new Promise<void>((resolve) => (onWrite = resolve))

  /** A signed-in server with Codex turned off, as the list holds it for plugin `id`. */
  async function addServer(id: string): Promise<void> {
    const credential = newBotToolCredentialId()
    const plugin = { key: `samples.${id}`, server: id, name: id }
    const server = { name: id, url: urlOf(id), credential }
    await changeBotToolEntries(mcpHostListFolder(), (entries) => [
      ...entries,
      { server, extras: { plugin, agentsOff: ['codex'] } }
    ])
    commitBotToolOAuth(mcpHostListFolder(), credential, () => ({
      url: urlOf(id),
      grant: 0,
      record: { resource: urlOf(id), tokens: { access_token: 'made-up', token_type: 'Bearer' } }
    }))
  }

  async function addApprovedPlugin(id: string): Promise<void> {
    await mkdir(folderOf(id), { recursive: true })
    const manifest = {
      manifestVersion: 1,
      id,
      publisher: 'samples',
      name: id,
      version: '1.0.0',
      engines: { orca: '>=1.0.0' },
      pluginApi: 1,
      contributes: { mcpServers: [{ name: id, url: urlOf(id) }] }
    }
    await writeFile(join(folderOf(id), 'orca-plugin.json'), JSON.stringify(manifest))
    const [plugin] = await discoverPlugins({
      pluginsDir: join(userDataPath, 'plugins'),
      devPluginPaths: [folderOf(id)],
      hostVersion: '1.4.0',
      requiredPluginKeys: []
    })
    if (!plugin || isInvalidDiscoveredPlugin(plugin)) {
      throw new Error(`${id} did not load`)
    }
    devPaths.push(folderOf(id))
    consents[plugin.pluginKey] = plugin.consentFingerprint
    await addServer(id)
  }

  async function servers() {
    const { entries } = await readHostEntries(mcpHostListFolder())
    return entries.map(({ server, extras }) => ({
      name: server.name,
      agentsOff: extras.agentsOff,
      token:
        'credential' in server && server.credential
          ? readBotToolOAuth(mcpHostListFolder(), server.credential)?.record.tokens?.access_token
          : undefined
    }))
  }

  function startService(): void {
    service = createService(userDataPath, {
      getDevPluginPaths: () => [...devPaths],
      getDisabledPlugins: () => [...disabled],
      getPluginConsents: () => ({ ...consents })
    })
    stopSync = installPluginMcpServerSync(service, () => onWrite())
  }

  async function addApprovedInstalledPlugin(id: string): Promise<void> {
    const installed = await installTestPlugin(
      userDataPath,
      { id, contributes: { mcpServers: [{ name: id, url: urlOf(id) }] } },
      {}
    )
    consents[installed.pluginKey] = installed.consentFingerprint
    await addServer(id)
  }

  beforeEach(async () => {
    userDataPath = await createUserDataPath()
    environment = getAppEnvironment()
    setAppEnvironment({ ...environment, getPath: () => userDataPath })
    initOrcaProfilePaths()
    useBotToolCredentialsRoot(join(userDataPath, 'credentials'))
    setSecretStore({
      isEncryptionAvailable: () => true,
      encryptString: (text) => Buffer.from(text, 'utf8'),
      decryptString: (cipher) => cipher.toString('utf8'),
      describeProtectionGap: () => null
    })
    devPaths = []
    disabled = []
    consents = {}
    onWrite = () => {}
    startService()
  })

  afterEach(async () => {
    stopSync()
    await service.dispose()
    initializeActiveTeamProfile(userDataPath, createDefaultLocalOrcaProfile(1))(undefined)
    useBotToolCredentialsRoot(null)
    _resetSecretStoreForTests()
    setAppEnvironment(environment)
    initOrcaProfilePaths()
  })

  it('keeps the sign-in and switches, but drops the server of a broken folder on unload', async () => {
    await addApprovedPlugin('alpha')
    await addApprovedPlugin('bravo')
    // A damaged installed copy must not hold what the development folder signed in to.
    await mkdir(join(userDataPath, 'plugins', 'samples.bravo'), { recursive: true })
    const initialized = nextWrite()
    await service.initialize()
    await initialized

    const written = nextWrite()
    await breakManifest('alpha')
    await breakManifest('bravo')
    await service.refresh()
    devPaths = [folderOf('alpha')]
    await service.refresh()
    await written

    expect(await servers()).toEqual([{ name: 'alpha', agentsOff: ['codex'], token: 'made-up' }])
  })

  it('keeps them when the folder is already broken at startup, until the plugin is disabled', async () => {
    await addApprovedPlugin('alpha')
    await addServer('unapproved')
    await breakManifest('alpha')
    const started = nextWrite()
    await service.initialize()
    await started
    expect(await servers()).toEqual([{ name: 'alpha', agentsOff: ['codex'], token: 'made-up' }])

    const written = nextWrite()
    await applyPluginEnablement({
      store: {
        getSettings: () => ({ ...getDefaultSettings(userDataPath), disabledPlugins: disabled }),
        updateSettings: (updates) => {
          disabled = updates.disabledPlugins ?? disabled
          return { ...getDefaultSettings(userDataPath), disabledPlugins: disabled }
        }
      },
      pluginService: service,
      pluginKey: 'samples.alpha',
      enabled: false
    })
    await written
    expect(await servers()).toEqual([])
  })

  it('drops a broken dev plugin server on unload after a restart even when a damaged installed copy shares its id', async () => {
    await addApprovedPlugin('bravo')
    await addApprovedInstalledPlugin('gamma')
    await mkdir(join(userDataPath, 'plugins', 'samples.bravo'), { recursive: true })
    await addServer('probe-init')
    const initialized = nextWrite()
    await service.initialize()
    await initialized

    // Simulate Orca restarting after the dev folder broke and the installed plugin became damaged.
    stopSync()
    await service.dispose()
    await breakManifest('bravo')
    await rm(join(userDataPath, 'plugins', 'samples.gamma', 'current'))

    startService()
    await addServer('probe-restart')
    const restarted = nextWrite()
    await service.initialize()
    await restarted
    expect(await servers()).toEqual([
      { name: 'bravo', agentsOff: ['codex'], token: 'made-up' },
      { name: 'gamma', agentsOff: ['codex'], token: 'made-up' }
    ])

    await addServer('probe-unload')
    const unloaded = nextWrite()
    devPaths = []
    await service.refresh()
    await unloaded
    expect(await servers()).toEqual([{ name: 'gamma', agentsOff: ['codex'], token: 'made-up' }])
  })

  it('drops a dev plugin server after a restart when team policy turns off development folders', async () => {
    await addApprovedPlugin('bravo')
    await mkdir(join(userDataPath, 'plugins', 'samples.bravo'), { recursive: true })
    await addServer('probe-init')
    const initialized = nextWrite()
    await service.initialize()
    await initialized

    stopSync()
    await service.dispose()
    const cloud = {
      userId: 'member',
      cloudProfileId: 'member-profile',
      email: 'member@example.test',
      linkedAt: 1
    }
    initializeActiveTeamProfile(userDataPath, { ...createDefaultLocalOrcaProfile(1), cloud })({
      accessToken: 'access',
      refreshToken: 'refresh',
      expiresAt: 2,
      identity: cloud,
      capabilities: {
        refreshedAt: 1,
        flags: { team_settings: true, [ORCA_CLOUD_TEAM_POLICY_FLAGS.allowMemberSources]: false },
        teamPolicy: { orgIds: ['acme'] }
      }
    })

    startService()
    await addServer('probe-policy')
    const synced = nextWrite()
    await service.initialize()
    await synced
    expect(await servers()).toEqual([])
  })

  it('clears the dev mark when an approved installed copy takes over so later install damage still holds it', async () => {
    await addApprovedPlugin('bravo')
    await addServer('probe-init')
    const initialized = nextWrite()
    await service.initialize()
    await initialized

    const installed = await installTestPlugin(
      userDataPath,
      { id: 'bravo', contributes: { mcpServers: [{ name: 'bravo', url: urlOf('bravo') }] } },
      {}
    )
    devPaths = []
    consents[installed.pluginKey] = installed.consentFingerprint
    await addServer('probe-takeover')
    const takenOver = nextWrite()
    await service.refresh()
    await takenOver

    stopSync()
    await service.dispose()
    await rm(join(userDataPath, 'plugins', 'samples.bravo', 'current'))

    startService()
    await addServer('probe-restart')
    const restarted = nextWrite()
    await service.initialize()
    await restarted
    expect(await servers()).toEqual([{ name: 'bravo', agentsOff: ['codex'], token: 'made-up' }])
  })
})
