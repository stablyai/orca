import {
  mkdtemp,
  mkdir,
  readdir,
  readFile,
  realpath,
  rm,
  symlink,
  writeFile
} from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  installPluginFromLocalPath,
  readPluginLockfile,
  removeInstalledPlugin,
  rollbackInstalledPlugin
} from './plugin-install'
import { PluginService } from '../plugin-service'
import { PluginMarketplaceInstaller } from '../catalog/plugin-marketplace-installer'
import { PluginMarketplaceService } from '../catalog/plugin-marketplace-service'
import { updatePluginFromCli } from '../cli/plugin-cli-update'
import { installPluginFromCli } from '../cli/plugin-cli-install'
import { listPluginsForClients } from '../discovery/plugin-client-list'
import { readPluginCurrentPointer } from './plugin-current-pointer'
import { readPluginRollbackVersion } from './plugin-rollback-candidate'
import { installStagedPluginTree } from './plugin-install-staging'
import { stagePluginLocalInstall } from './plugin-staged-install'
import { getRequiredTeamPlugins } from './plugin-team-install-policy'
import { createDefaultLocalOrcaProfile } from '../../../shared/orca-profiles/orca-profiles'
import { initializeActiveTeamProfile } from '../../orca-profiles/cloud-auth/active-team-capabilities'
import type * as ParcelWatcherProcess from '../../filesystem/watcher-process/parcel-watcher-process'
import type { PluginWorkerHandle } from '../workers/parent-process/plugin-host-process-types'
import type { PluginWorkerFactory } from '../workers/worker-supervision/plugin-worker-startup'

// Why: a dev folder would load native @parcel/watcher in this worker; on Linux its in-process
// fallback drops `mode: 'shallow'` and recursively watches the shared temp root, where Bun aborted.
const watchedDevRoots = vi.hoisted((): string[] => [])
vi.mock('../../filesystem/watcher-process/parcel-watcher-process', async (importOriginal) => ({
  ...(await importOriginal<typeof ParcelWatcherProcess>()),
  subscribeViaWatcherProcess: async (dir: string) => {
    watchedDevRoots.push(dir)
    return { unsubscribe: async () => {} }
  }
}))

const roots: string[] = []

async function tempRoot(prefix: string): Promise<string> {
  const root = await mkdtemp(join(tmpdir(), prefix))
  roots.push(root)
  return root
}

async function writePluginSource(
  root: string,
  options: {
    id?: string
    version?: string
    panelEntry?: string
    includePanel?: boolean
    worker?: boolean
    dataOnly?: boolean
  } = {}
): Promise<void> {
  const panelEntry = options.panelEntry ?? 'panel.html'
  await writeFile(
    join(root, 'orca-plugin.json'),
    JSON.stringify({
      manifestVersion: 1,
      id: options.id ?? 'demo',
      publisher: 'samples',
      name: 'Demo',
      version: options.version ?? '1.0.0',
      engines: { orca: '>=1.0.0' },
      pluginApi: 1,
      ...(options.worker ? { main: 'worker.js' } : {}),
      contributes: options.dataOnly
        ? {}
        : {
            panels: [{ id: 'panel', title: 'Panel', entry: panelEntry }],
            commands: [],
            events: []
          },
      capabilities: []
    })
  )
  if (!options.dataOnly && options.includePanel !== false) {
    await writeFile(join(root, panelEntry), '<h1>Panel</h1>')
  }
  if (options.worker) {
    await writeFile(join(root, 'worker.js'), 'export function activate() {}\n')
  }
}

function createPluginServices(input: {
  userDataPath: string
  devPluginPaths?: string[]
  disabledPlugins?: string[]
  consents?: Record<string, string>
  workerFactory?: PluginWorkerFactory
}) {
  const hostVersion = '1.4.0'
  const consents = input.consents ?? {}
  const disabledPlugins = input.disabledPlugins ?? []
  const devPluginPaths = input.devPluginPaths ?? []
  const service = new PluginService({
    userDataPath: input.userDataPath,
    hostVersion,
    isPluginSystemEnabled: () => true,
    getDisabledPlugins: () => disabledPlugins,
    getPluginConsents: () => consents,
    getDevPluginPaths: () => devPluginPaths,
    ...(input.workerFactory ? { workerFactory: input.workerFactory } : {})
  })
  const marketplace = new PluginMarketplaceService({ pluginsDataDir: input.userDataPath })
  const installer = new PluginMarketplaceInstaller({
    userDataPath: input.userDataPath,
    hostVersion,
    marketplace,
    revokeConsent: () => async () => {}
  })
  return { service, marketplace, installer }
}

function fakeWorkerHandle(): PluginWorkerHandle {
  return {
    commands: [],
    invokeCommand: async () => undefined,
    deliverEvent: () => {},
    requestFromPanel: async () => undefined,
    runHook: async () => undefined,
    notifyDataChanged: () => {},
    lastActivityAt: () => Date.now(),
    inFlightCount: () => 0,
    dispose: async () => {},
    kill: () => {},
    onExit: () => {}
  }
}

afterEach(async () => {
  vi.unstubAllEnvs()
  vi.restoreAllMocks()
  watchedDevRoots.length = 0
  await Promise.all(roots.splice(0).map((root) => rm(root, { recursive: true, force: true })))
})

describe('installPluginFromLocalPath', () => {
  it('keeps the current plugin and never offers a failed update as a rollback', async () => {
    const sourcePath = await tempRoot('orca-plugin-source-')
    const pluginsDir = await tempRoot('orca-plugin-installs-')
    await writePluginSource(sourcePath)
    const first = await installPluginFromLocalPath({ pluginsDir, sourcePath, hostVersion: '1.4.0' })
    expect(first.ok).toBe(true)
    if (!first.ok) {
      return
    }
    await writePluginSource(sourcePath, { version: '2.0.0' })
    await rm(join(pluginsDir, 'plugins.lock.json'))
    await mkdir(join(pluginsDir, 'plugins.lock.json'))

    const failed = await installPluginFromLocalPath({
      pluginsDir,
      sourcePath,
      hostVersion: '1.4.0'
    })

    expect(failed).toMatchObject({ ok: false })
    await expect(readPluginCurrentPointer(join(pluginsDir, first.pluginKey))).resolves.toBe(
      first.contentHash
    )
    await expect(readPluginRollbackVersion(join(pluginsDir, first.pluginKey))).resolves.toBeNull()
  })

  it('can still roll back after a team policy change rejects a staged update', async () => {
    const userDataPath = await tempRoot('orca-plugin-rollback-')
    const pluginsDir = join(userDataPath, 'plugins')
    const sourcePath = await tempRoot('orca-plugin-source-')
    const hostVersion = '1.4.0'
    const pluginKey = 'samples.demo'
    const pluginDir = join(pluginsDir, pluginKey)
    const stage = async (version: string) => {
      await writePluginSource(sourcePath, { version })
      return stagePluginLocalInstall({ pluginsDir, path: sourcePath, hostVersion })
    }
    for (const version of ['1.0.0', '2.0.0']) {
      const staged = await stage(version)
      await expect(staged.install()).resolves.toMatchObject({ ok: true, version })
    }
    const update = await stage('3.0.0')
    const localProfile = createDefaultLocalOrcaProfile(1)
    const cloud = {
      userId: 'member',
      cloudProfileId: 'member-profile',
      email: 'member@example.test',
      linkedAt: 1
    }
    try {
      initializeActiveTeamProfile(userDataPath, { ...localProfile, cloud })({
        accessToken: 'access',
        refreshToken: 'refresh',
        expiresAt: 2,
        identity: cloud,
        capabilities: {
          refreshedAt: 1,
          flags: { team_settings: true },
          teamPolicy: { orgIds: ['acme'], blockedPlugins: [pluginKey] }
        }
      })
      await expect(update.install()).resolves.toMatchObject({
        ok: false,
        error: expect.stringMatching(/blocked/i)
      })
      const previous = await stage('1.0.0')
      await expect(previous.install()).resolves.toMatchObject({ ok: false })
    } finally {
      initializeActiveTeamProfile(userDataPath, localProfile)(undefined)
    }

    expect((await readPluginLockfile(pluginsDir)).plugins[pluginKey]?.version).toBe('2.0.0')
    await expect(readPluginRollbackVersion(pluginDir)).resolves.toBe('1.0.0')
    await expect(
      rollbackInstalledPlugin({ pluginsDir, pluginKey, hostVersion })
    ).resolves.toMatchObject({
      ok: true,
      version: '1.0.0'
    })
    await expect(readPluginRollbackVersion(pluginDir)).resolves.toBe('2.0.0')
  })

  it('refuses a local staged install modified after staging without publishing or pruning rollback', async () => {
    const sourcePath = await tempRoot('orca-plugin-toctou-source-')
    const pluginsDir = await tempRoot('orca-plugin-toctou-installs-')
    await writePluginSource(sourcePath)
    const first = await installPluginFromLocalPath({ pluginsDir, sourcePath, hostVersion: '1.4.0' })
    expect(first.ok).toBe(true)
    if (!first.ok) {
      return
    }
    await writeFile(join(sourcePath, 'panel.html'), '<h1>v2</h1>')
    const second = await installPluginFromLocalPath({
      pluginsDir,
      sourcePath,
      hostVersion: '1.4.0'
    })
    expect(second.ok).toBe(true)
    if (!second.ok) {
      return
    }

    const pluginDir = join(pluginsDir, first.pluginKey)
    const provenanceDir = join(pluginDir, '.install-provenance')
    const pluginEntriesBefore = (await readdir(pluginDir)).sort()
    const provenanceBefore = (await readdir(provenanceDir)).sort()
    await writeFile(join(sourcePath, 'panel.html'), '<h1>v3-staged</h1>')
    const staged = await stagePluginLocalInstall({
      pluginsDir,
      path: sourcePath,
      hostVersion: '1.4.0'
    })

    await writeFile(join(sourcePath, 'panel.html'), '<h1>v4-changed</h1>')
    await expect(staged.install()).resolves.toEqual({
      ok: false,
      error: 'the plugin folder changed while it was being installed; run again'
    })
    await expect(readPluginCurrentPointer(pluginDir)).resolves.toBe(second.contentHash)
    expect((await readPluginLockfile(pluginsDir)).plugins[first.pluginKey]?.contentHash).toBe(
      second.contentHash
    )
    expect((await readdir(pluginDir)).sort()).toEqual(pluginEntriesBefore)
    expect((await readdir(provenanceDir)).sort()).toEqual(provenanceBefore)
  })

  it('serializes concurrent installs so lockfile entries are not lost', async () => {
    const firstSource = await tempRoot('orca-plugin-source-')
    const secondSource = await tempRoot('orca-plugin-source-')
    const pluginsDir = await tempRoot('orca-plugin-installs-')
    await writePluginSource(firstSource, { id: 'first' })
    await writePluginSource(secondSource, { id: 'second' })

    const results = await Promise.all([
      installPluginFromLocalPath({ pluginsDir, sourcePath: firstSource, hostVersion: '1.4.0' }),
      installPluginFromLocalPath({ pluginsDir, sourcePath: secondSource, hostVersion: '1.4.0' })
    ])
    expect(results.every((result) => result.ok)).toBe(true)
    const lock: { plugins: Record<string, unknown> } = JSON.parse(
      await readFile(join(pluginsDir, 'plugins.lock.json'), 'utf8')
    )
    expect(Object.keys(lock.plugins).sort()).toEqual(['samples.first', 'samples.second'])
  })
})

describe('updatePluginFromCli', () => {
  it('reports dev-shadowed while an approved development folder keeps overriding the installed copy', async () => {
    const userDataPath = await tempRoot('orca-plugin-update-dev-')
    const sourcePath = await realpath(await tempRoot('orca-plugin-source-'))
    const pluginsDir = join(userDataPath, 'plugins')
    await writePluginSource(sourcePath)
    await expect(
      installPluginFromLocalPath({ pluginsDir, sourcePath, hostVersion: '1.4.0' })
    ).resolves.toMatchObject({ ok: true, pluginKey: 'samples.demo' })

    const consents: Record<string, string> = {}
    const { service, marketplace, installer } = createPluginServices({
      userDataPath,
      devPluginPaths: [sourcePath],
      consents,
      workerFactory: async () => fakeWorkerHandle()
    })
    try {
      await service.initialize()
      const firstDist = service.findValidPlugin('samples.demo')
      if (!firstDist) {
        throw new Error('development plugin was not discovered')
      }
      consents[firstDist.pluginKey] = firstDist.consentFingerprint
      await service.refresh()

      await writePluginSource(sourcePath, { version: '2.0.0', worker: true })
      await service.refresh()
      const dev = service.findValidPlugin('samples.demo')
      if (!dev) {
        throw new Error('development plugin was not discovered after the version bump')
      }
      // Bumping the manifest changes the reviewed dev fingerprint; re-consent so the dev copy is
      // approved and running, as in the reported scenario (needsReconsent: false).
      consents[dev.pluginKey] = dev.consentFingerprint
      await service.refresh()
      const approvedConsents = { ...consents }
      await service.eventDelivery.ensureWorker(dev)
      const list = await listPluginsForClients(service)
      expect(list.find((entry) => entry.pluginKey === 'samples.demo')).toMatchObject({
        isDev: true,
        status: 'running',
        needsReconsent: false
      })

      const applyConsent = vi.fn(async () => {})
      const result = await updatePluginFromCli(
        {
          service,
          catalogs: { marketplace, installer },
          applyConsent,
          executionHost: 'local',
          caller: undefined
        },
        'samples.demo',
        undefined
      )
      expect(result).toMatchObject({
        status: 'updated',
        pluginKey: 'samples.demo',
        version: '2.0.0',
        previousVersion: '1.0.0',
        approval: 'dev-shadowed'
      })
      expect((await readPluginLockfile(pluginsDir)).plugins['samples.demo']?.version).toBe('2.0.0')
      expect(service.findValidPlugin('samples.demo')?.isDev).toBe(true)
      expect(consents).toEqual(approvedConsents)
      expect(applyConsent).not.toHaveBeenCalled()

      // Confirming --approve does not bypass the dev-shadowed outcome: dev overrides have no
      // approved predecessor (grants === false), so approvePluginFromCli is not reached.
      await writePluginSource(sourcePath, { version: '3.0.0', worker: true })
      await service.refresh()
      const devNext = service.findValidPlugin('samples.demo')
      if (!devNext) {
        throw new Error('development plugin was not discovered after the second version bump')
      }
      consents[devNext.pluginKey] = devNext.consentFingerprint
      await service.refresh()
      const approvedNextConsents = { ...consents }
      const approvedResult = await updatePluginFromCli(
        {
          service,
          catalogs: { marketplace, installer },
          applyConsent,
          executionHost: 'local',
          caller: undefined
        },
        'samples.demo',
        'ap1-not-used'
      )
      expect(approvedResult).toMatchObject({
        status: 'updated',
        version: '3.0.0',
        approval: 'dev-shadowed'
      })
      expect(consents).toEqual(approvedNextConsents)
      expect(applyConsent).not.toHaveBeenCalled()
    } finally {
      await service.dispose()
    }
  })

  it('keeps not-approved for an unapproved update without a development override', async () => {
    const userDataPath = await tempRoot('orca-plugin-update-unapproved-')
    const sourcePath = await realpath(await tempRoot('orca-plugin-source-'))
    const pluginsDir = join(userDataPath, 'plugins')
    await writePluginSource(sourcePath)
    await expect(
      installPluginFromLocalPath({ pluginsDir, sourcePath, hostVersion: '1.4.0' })
    ).resolves.toMatchObject({ ok: true, pluginKey: 'samples.demo' })

    const consents: Record<string, string> = {}
    const { service, marketplace, installer } = createPluginServices({
      userDataPath,
      consents
    })
    try {
      await service.initialize()
      await writePluginSource(sourcePath, { version: '2.0.0' })
      await service.refresh()
      const result = await updatePluginFromCli(
        {
          service,
          catalogs: { marketplace, installer },
          applyConsent: async () => {},
          executionHost: 'local',
          caller: undefined
        },
        'samples.demo',
        undefined
      )
      expect(result).toMatchObject({ status: 'updated', approval: 'not-approved' })
    } finally {
      await service.dispose()
    }
  })

  it('does not report dev-shadowed when the dev copy is disabled', async () => {
    const userDataPath = await tempRoot('orca-plugin-update-dev-disabled-')
    const sourcePath = await realpath(await tempRoot('orca-plugin-source-'))
    const pluginsDir = join(userDataPath, 'plugins')
    await writePluginSource(sourcePath)
    await expect(
      installPluginFromLocalPath({ pluginsDir, sourcePath, hostVersion: '1.4.0' })
    ).resolves.toMatchObject({ ok: true, pluginKey: 'samples.demo' })

    const consents: Record<string, string> = {}
    const disabledPlugins = ['samples.demo']
    const { service, marketplace, installer } = createPluginServices({
      userDataPath,
      devPluginPaths: [sourcePath],
      disabledPlugins,
      consents
    })
    try {
      await service.initialize()
      const dev = service.findValidPlugin('samples.demo')
      if (!dev) {
        throw new Error('development plugin was not discovered')
      }
      expect(dev.isDev).toBe(true)
      consents[dev.pluginKey] = dev.consentFingerprint
      await service.refresh()
      await writePluginSource(sourcePath, { version: '2.0.0' })
      await service.refresh()
      expect(service.findValidPlugin('samples.demo')?.isDev).toBe(true)
      const result = await updatePluginFromCli(
        {
          service,
          catalogs: { marketplace, installer },
          applyConsent: async () => {},
          executionHost: 'local',
          caller: undefined
        },
        'samples.demo',
        undefined
      )
      expect(result).toMatchObject({ status: 'updated', approval: 'not-approved' })
      expect(result.approval).not.toBe('dev-shadowed')
    } finally {
      await service.dispose()
    }
  })

  it('keeps install behavior when a dev folder overrides the installed copy', async () => {
    const userDataPath = await tempRoot('orca-plugin-install-dev-')
    const sourcePath = await realpath(await tempRoot('orca-plugin-source-'))
    await writePluginSource(sourcePath, { dataOnly: true })
    await expect(
      installPluginFromLocalPath({
        pluginsDir: join(userDataPath, 'plugins'),
        sourcePath,
        hostVersion: '1.4.0'
      })
    ).resolves.toMatchObject({ ok: true, pluginKey: 'samples.demo' })

    const consents: Record<string, string> = {}
    const { service, marketplace, installer } = createPluginServices({
      userDataPath,
      devPluginPaths: [sourcePath],
      consents
    })
    try {
      await service.initialize()
      const dev = service.findValidPlugin('samples.demo')
      if (!dev) {
        throw new Error('development plugin was not discovered')
      }
      consents[dev.pluginKey] = dev.consentFingerprint
      await service.refresh()
      const approvedConsents = { ...consents }
      const applyConsent = vi.fn(async () => {})
      const deps = {
        service,
        catalogs: { marketplace, installer },
        applyConsent,
        executionHost: 'local',
        caller: undefined
      }
      const result = await installPluginFromCli(
        deps,
        { kind: 'local-path', path: sourcePath },
        undefined
      )
      expect(result.approval).toBe('already-approved')
      expect(result.approval).not.toBe('dev-shadowed')
      expect(consents).toEqual(approvedConsents)
      expect(applyConsent).not.toHaveBeenCalled()
    } finally {
      await service.dispose()
    }
  })

  it('keeps not-approved when the dev override is pending', async () => {
    const userDataPath = await tempRoot('orca-plugin-update-dev-pending-')
    const sourcePath = await realpath(await tempRoot('orca-plugin-source-'))
    const pluginsDir = join(userDataPath, 'plugins')
    await writePluginSource(sourcePath)
    await expect(
      installPluginFromLocalPath({ pluginsDir, sourcePath, hostVersion: '1.4.0' })
    ).resolves.toMatchObject({ ok: true, pluginKey: 'samples.demo' })

    const consents: Record<string, string> = {}
    const { service, marketplace, installer } = createPluginServices({
      userDataPath,
      devPluginPaths: [sourcePath],
      consents
    })
    try {
      await service.initialize()
      expect(service.findValidPlugin('samples.demo')?.isDev).toBe(true)
      await writePluginSource(sourcePath, { version: '2.0.0' })
      await service.refresh()
      expect(service.findValidPlugin('samples.demo')?.isDev).toBe(true)
      const result = await updatePluginFromCli(
        {
          service,
          catalogs: { marketplace, installer },
          applyConsent: async () => {},
          executionHost: 'local',
          caller: undefined
        },
        'samples.demo',
        undefined
      )
      expect(result).toMatchObject({ status: 'updated', approval: 'not-approved' })
      expect(result.approval).not.toBe('dev-shadowed')
    } finally {
      await service.dispose()
    }
  })

  it('refuses to install a different plugin when an update source changes its id', async () => {
    const userDataPath = await tempRoot('orca-plugin-update-')
    const sourcePath = await tempRoot('orca-plugin-source-')
    const pluginsDir = join(userDataPath, 'plugins')
    const hostVersion = '1.4.0'
    await writePluginSource(sourcePath)
    const installed = await installPluginFromLocalPath({ pluginsDir, sourcePath, hostVersion })
    expect(installed).toMatchObject({ ok: true, pluginKey: 'samples.demo' })
    const before = await readPluginLockfile(pluginsDir)
    await writePluginSource(sourcePath, { id: 'other' })

    const service = new PluginService({
      userDataPath,
      hostVersion,
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => [],
      getPluginConsents: () => ({}),
      getDevPluginPaths: () => []
    })
    const marketplace = new PluginMarketplaceService({ pluginsDataDir: userDataPath })
    const installer = new PluginMarketplaceInstaller({
      userDataPath,
      hostVersion,
      marketplace,
      revokeConsent: () => async () => {}
    })
    try {
      await service.initialize()
      const deps = {
        service,
        catalogs: { marketplace, installer },
        applyConsent: async () => {},
        executionHost: 'local',
        caller: undefined
      }
      await expect(updatePluginFromCli(deps, 'samples.demo', undefined)).rejects.toThrow(
        /samples\.demo.*samples\.other/
      )
      expect(await readPluginLockfile(pluginsDir)).toEqual(before)
    } finally {
      await service.dispose()
    }
  })
})

describe('removeInstalledPlugin', () => {
  it('revokes activation for an approved install that conflicts with a team release rule', async () => {
    const userDataPath = await tempRoot('orca-required-plugin-')
    const stagingDir = await tempRoot('orca-required-plugin-source-')
    const pluginsDir = join(userDataPath, 'plugins')
    const pluginKey = 'samples.demo'
    const requiredCatalog = {
      kind: 'git',
      url: 'https://git.example.test/acme/catalog.git',
      ref: 'main'
    } as const
    const oldCatalog = { ...requiredCatalog, url: 'https://git.example.test/other/catalog.git' }
    const pluginSource = { url: 'https://git.example.test/samples/demo.git', ref: 'main' }
    const install = (catalog: typeof pluginSource) =>
      installStagedPluginTree({
        pluginsDir,
        stagingDir,
        hostVersion: '1.4.0',
        source: {
          kind: 'marketplace',
          marketplace: { ...catalog, resolvedCommit: 'a'.repeat(40) },
          plugin: pluginSource
        },
        resolvedCommit: 'b'.repeat(40),
        identity: { pluginKey }
      })
    await writePluginSource(stagingDir)
    const first = await install(oldCatalog)
    if (!first.ok) {
      throw new Error(first.error)
    }

    const cloud = {
      userId: 'member',
      cloudProfileId: 'member-profile',
      email: 'member@example.test',
      linkedAt: 1
    }
    const localProfile = createDefaultLocalOrcaProfile(1)
    const applyRequirement = (version: string) =>
      initializeActiveTeamProfile(userDataPath, { ...localProfile, cloud })({
        accessToken: 'access',
        refreshToken: 'refresh',
        expiresAt: 2,
        identity: cloud,
        capabilities: {
          refreshedAt: 1,
          flags: { team_settings: true },
          teamPolicy: {
            orgIds: ['acme'],
            internalCatalogs: [requiredCatalog],
            requiredPlugins: [pluginKey],
            requiredPluginRules: [{ pluginKey, catalog: requiredCatalog, version }]
          }
        }
      })
    const clearRequirement = () =>
      initializeActiveTeamProfile(userDataPath, localProfile)(undefined)
    const disabled: string[] = []
    const consents = { [pluginKey]: first.consentFingerprint }

    const service = new PluginService({
      userDataPath,
      hostVersion: '1.4.0',
      isPluginSystemEnabled: () => true,
      getDisabledPlugins: () => disabled,
      getRequiredPlugins: getRequiredTeamPlugins,
      getPluginConsents: () => consents,
      getDevPluginPaths: () => []
    })
    const remove = () =>
      removeInstalledPlugin({
        pluginsDir,
        pluginsDataDir: join(userDataPath, 'plugins-data'),
        pluginKey
      })
    try {
      await service.initialize()
      expect(service.findApprovedPlugin(pluginKey)).not.toBeNull()

      applyRequirement('^1.0.0')
      expect(service.findApprovedPlugin(pluginKey)).toBeNull()
      await service.refresh()
      expect(service.findValidPlugin(pluginKey)).not.toBeNull()
      expect(service.findApprovedPlugin(pluginKey)).toBeNull()

      clearRequirement()
      expect(service.findApprovedPlugin(pluginKey)).not.toBeNull()
      expect(disabled).toEqual([])
      expect(consents).toEqual({ [pluginKey]: first.consentFingerprint })

      applyRequirement('^1.0.0')
      await remove()
      expect(await readPluginLockfile(pluginsDir)).toEqual({ version: 1, plugins: {} })

      disabled.push(pluginKey)
      expect(await install(requiredCatalog)).toMatchObject({ ok: true })
      await service.refresh()
      expect(service.findApprovedPlugin(pluginKey)).not.toBeNull()
      await expect(remove()).rejects.toThrow('required by your team')

      disabled.pop()
      applyRequirement('^2.0.0')
      expect(service.findApprovedPlugin(pluginKey)).toBeNull()
      await remove()
    } finally {
      await service.dispose()
      clearRequirement()
    }
  })

  it('rejects a resolved uninstall target outside its root', async () => {
    const pluginsDir = await tempRoot('orca-plugin-installs-')
    const pluginsDataDir = await tempRoot('orca-plugin-data-')
    const outside = await tempRoot('orca-plugin-outside-')
    const marker = join(outside, 'keep.txt')
    await writeFile(marker, 'keep')
    await symlink(
      outside,
      join(pluginsDir, 'samples.demo'),
      process.platform === 'win32' ? 'junction' : 'dir'
    )

    await expect(
      removeInstalledPlugin({
        pluginsDir,
        pluginsDataDir,
        pluginKey: 'samples.demo'
      })
    ).rejects.toThrow('outside')
    await expect(readFile(marker, 'utf8')).resolves.toBe('keep')
  })

  it('runs beforeRemove before deleting files and keeps them when it fails', async () => {
    const pluginsDir = await tempRoot('orca-plugin-installs-')
    const pluginsDataDir = await tempRoot('orca-plugin-data-')
    const key = 'samples.demo'
    await mkdir(join(pluginsDir, key))
    await writeFile(join(pluginsDir, key, 'content'), 'installed')

    await expect(
      removeInstalledPlugin({
        pluginsDir,
        pluginsDataDir,
        pluginKey: key,
        beforeRemove: () => {
          throw new Error('consent store unavailable')
        }
      })
    ).rejects.toThrow('consent store unavailable')
    await expect(readFile(join(pluginsDir, key, 'content'), 'utf8')).resolves.toBe('installed')

    const observed: string[] = []
    await removeInstalledPlugin({
      pluginsDir,
      pluginsDataDir,
      pluginKey: key,
      beforeRemove: async () => {
        observed.push(await readFile(join(pluginsDir, key, 'content'), 'utf8'))
      }
    })
    expect(observed).toEqual(['installed'])
    await expect(readFile(join(pluginsDir, key, 'content'))).rejects.toThrow()
  })
})
