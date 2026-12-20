import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import type { PluginSettingContribution } from '../../../shared/plugins/contributions/plugin-settings-contribution'
import type { ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import type { PluginService } from '../plugin-service'
import { bindPluginHostServices } from '../workers/host-api/plugin-host-service-bindings'
import { PluginKvStore } from './plugin-storage-store'
import { resolvePluginSettings } from './plugin-setting-options'
import {
  readRuntimeSettingDefaults,
  readRuntimeSettingSecretKeys
} from './plugin-runtime-setting-defaults'

const pluginKey = 'acme.notes'
const base: PluginSettingContribution = {
  key: 'base',
  title: 'Base',
  type: 'string',
  default: 'manifest'
}

function pluginAt(
  rootDir = '/plugins/notes',
  key = pluginKey,
  settings: PluginSettingContribution[] = [base]
): ValidDiscoveredPlugin {
  return {
    pluginKey: key,
    rootDir,
    consentFingerprint: 'f',
    contentHash: 'h',
    isDev: false,
    manifest: {
      manifestVersion: 2,
      execution: 'trusted-worker',
      main: 'main.js',
      contributes: { settings }
    } as unknown as ValidDiscoveredPlugin['manifest']
  }
}

function hostServices(directory: string, plugin: ValidDiscoveredPlugin) {
  return bindPluginHostServices({
    delegate: {
      resolveActiveWorktreeContext: async () => null,
      listTerminals: async () => ({ terminals: [] }),
      sendTerminal: async () => ({ accepted: true }),
      dispatchPluginNotification: async () => ({ delivered: true })
    },
    pluginsDataDir: directory,
    declaredSettings: plugin.manifest.contributes.settings,
    providedSettingDefaults: readRuntimeSettingDefaults(plugin),
    providedSecretKeys: readRuntimeSettingSecretKeys(plugin)
  })
}

const directories: string[] = []

afterEach(async () => {
  for (const directory of directories.splice(0)) {
    await rm(directory, { recursive: true, force: true })
  }
})

describe('runtime plugin setting defaults', () => {
  it('shares validated worker field defaults with runtime reads while stored values win', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-settings-'))
    directories.push(directory)
    const plugin = pluginAt()
    const fields: PluginSettingContribution[] = [
      { key: 'region', title: 'Region', type: 'string', default: 'us' },
      {
        key: 'token',
        title: 'Token',
        type: 'string',
        secret: true
      }
    ]
    const ensureWorker = vi.fn(async () => ({
      requestSettings: vi.fn(async () => ({ fields, actions: [] }))
    }))
    const service = {
      findValidPlugin: () => plugin,
      findApprovedPlugin: () => plugin,
      getGrantedCapabilities: () => ['settings:own', 'secrets:own'],
      eventDelivery: { ensureWorker },
      options: { userDataPath: directory }
    } as unknown as PluginService

    const resolved = await resolvePluginSettings(service, pluginKey)
    expect(resolved.fields.map((field) => field.key)).toEqual(['base', 'region', 'token'])
    expect(readRuntimeSettingDefaults(plugin)).toEqual({ base: 'manifest', region: 'us' })
    expect(readRuntimeSettingSecretKeys(plugin)).toEqual(['token'])

    const services = hostServices(directory, plugin)
    expect(services.settings.getAll(pluginKey)).toEqual({ base: 'manifest', region: 'us' })
    expect(services.settings.set(pluginKey, 'token', 'new')).toEqual({
      ok: false,
      error: 'token belongs in the secret store'
    })

    const store = new PluginKvStore(directory, pluginKey, 'settings.json')
    await store.set('region', 'eu')
    await store.set('token', 'plain')
    expect(services.settings.getAll(pluginKey)).toEqual({ base: 'manifest', region: 'eu' })
    expect(store.getAll()).toEqual({ region: 'eu', token: 'plain' })
    expect(ensureWorker).toHaveBeenCalledTimes(1)

    expect(readRuntimeSettingDefaults(pluginAt('/plugins/notes-v2'))).toEqual({})
    const unavailable = {
      ...service,
      findValidPlugin: () => null
    } as unknown as PluginService
    await resolvePluginSettings(unavailable, pluginKey)
    expect(readRuntimeSettingDefaults(plugin)).toEqual({})
  })

  it('keys runtime defaults by the dev worker revision', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-settings-'))
    directories.push(directory)
    const plugin = { ...pluginAt(), isDev: true, devRevision: 'rev-1' }
    const fields: PluginSettingContribution[] = [
      { key: 'region', title: 'Region', type: 'string', default: 'us' }
    ]
    const ensureWorker = vi.fn(async () => ({
      requestSettings: vi.fn(async () => ({ fields, actions: [] }))
    }))
    const service = {
      findValidPlugin: () => plugin,
      findApprovedPlugin: () => plugin,
      getGrantedCapabilities: () => ['settings:own'],
      eventDelivery: { ensureWorker },
      options: { userDataPath: directory }
    } as unknown as PluginService

    await resolvePluginSettings(service, pluginKey)
    expect(readRuntimeSettingDefaults(plugin)).toEqual({ base: 'manifest', region: 'us' })
    expect(readRuntimeSettingDefaults({ ...plugin, devRevision: 'rev-2' })).toEqual({})
    expect(readRuntimeSettingSecretKeys({ ...plugin, devRevision: 'rev-2' })).toEqual([])
  })

  it('does not let a stale rejected identity overwrite newer defaults', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-settings-'))
    directories.push(directory)
    const pluginA = pluginAt()
    const pluginB = pluginAt()
    let current = pluginA
    let releaseA: (value: { fields: PluginSettingContribution[]; actions: [] }) => void = () =>
      undefined
    const formA = new Promise<{ fields: PluginSettingContribution[]; actions: [] }>((resolve) => {
      releaseA = resolve
    })
    const region: PluginSettingContribution = {
      key: 'region',
      title: 'Region',
      type: 'string',
      default: 'us'
    }
    const ensureWorker = vi.fn(async (plugin: ValidDiscoveredPlugin) => ({
      requestSettings: vi.fn(async () =>
        plugin === pluginA ? formA : { fields: [region], actions: [] }
      )
    }))
    const service = {
      findValidPlugin: () => current,
      findApprovedPlugin: () => current,
      getGrantedCapabilities: () => ['settings:own'],
      eventDelivery: { ensureWorker },
      options: { userDataPath: directory }
    } as unknown as PluginService

    const stale = resolvePluginSettings(service, pluginKey)
    current = pluginB
    const fresh = await resolvePluginSettings(service, pluginKey)
    expect(fresh.fields.map((field) => field.key)).toEqual(['base', 'region'])
    expect(readRuntimeSettingDefaults(pluginB)).toEqual({ base: 'manifest', region: 'us' })

    releaseA({
      fields: [{ key: 'other', title: 'Other', type: 'string', default: 'x' }],
      actions: []
    })
    await stale
    expect(readRuntimeSettingDefaults(pluginB)).toEqual({ base: 'manifest', region: 'us' })
  })

  it('keeps remembered worker secret keys when resolutions fall back', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-settings-'))
    directories.push(directory)
    const key = 'acme.fallback-secrets'
    const manifestSecret: PluginSettingContribution = {
      key: 'manifestSecret',
      title: 'Manifest secret',
      type: 'string',
      secret: true
    }
    const plugin = pluginAt('/plugins/fallback', key, [base, manifestSecret])
    const region: PluginSettingContribution = {
      key: 'region',
      title: 'Region',
      type: 'string',
      default: 'us'
    }
    const workerSecret: PluginSettingContribution = {
      key: 'workerSecret',
      title: 'Worker secret',
      type: 'string',
      secret: true
    }
    const ensureWorker = vi.fn(async () => ({
      requestSettings: vi.fn(async () => ({ fields: [region, workerSecret], actions: [] }))
    }))
    const service = {
      findValidPlugin: () => plugin,
      findApprovedPlugin: () => plugin,
      getGrantedCapabilities: () => ['settings:own', 'secrets:own'],
      eventDelivery: { ensureWorker },
      options: { userDataPath: directory }
    } as unknown as PluginService

    await resolvePluginSettings(service, key)
    expect(readRuntimeSettingSecretKeys(plugin)).toEqual(['manifestSecret', 'workerSecret'])

    const noGrant = { ...service, getGrantedCapabilities: () => [] } as unknown as PluginService
    await resolvePluginSettings(noGrant, key)
    expect(readRuntimeSettingDefaults(plugin)).toEqual({ base: 'manifest' })
    expect(readRuntimeSettingSecretKeys(plugin)).toEqual(['manifestSecret', 'workerSecret'])

    const noWorker = {
      ...service,
      eventDelivery: { ensureWorker: vi.fn(async () => null) }
    } as unknown as PluginService
    await resolvePluginSettings(noWorker, key)
    expect(readRuntimeSettingSecretKeys(plugin)).toEqual(['manifestSecret', 'workerSecret'])
  })

  it('keeps remembered worker secret keys when the form request rejects', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-settings-'))
    directories.push(directory)
    const key = 'acme.rejected-form-secrets'
    const manifestSecret: PluginSettingContribution = {
      key: 'manifestSecret',
      title: 'Manifest secret',
      type: 'string',
      secret: true
    }
    const plugin = pluginAt('/plugins/rejected', key, [base, manifestSecret])
    const workerSecret: PluginSettingContribution = {
      key: 'workerSecret',
      title: 'Worker secret',
      type: 'string',
      secret: true
    }
    const requestSettings = vi
      .fn()
      .mockResolvedValueOnce({ fields: [workerSecret], actions: [] })
      .mockRejectedValueOnce(new Error('worker form failed'))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only what resolvePluginSettings reads.
    const service = {
      findValidPlugin: () => plugin,
      findApprovedPlugin: () => plugin,
      getGrantedCapabilities: () => ['settings:own', 'secrets:own'],
      eventDelivery: { ensureWorker: vi.fn(async () => ({ requestSettings })) },
      options: { userDataPath: directory }
    } as unknown as PluginService

    await resolvePluginSettings(service, key)
    expect(readRuntimeSettingSecretKeys(plugin)).toEqual(['manifestSecret', 'workerSecret'])

    await resolvePluginSettings(service, key)
    expect(readRuntimeSettingDefaults(plugin)).toEqual({ base: 'manifest' })
    expect(readRuntimeSettingSecretKeys(plugin)).toEqual(['manifestSecret', 'workerSecret'])
  })

  it('rejects ordinary settings writes to remembered worker secret keys', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-settings-'))
    directories.push(directory)
    const key = 'acme.remembered-secret-write'
    const plugin = pluginAt('/plugins/remembered-write', key, [base])
    const region: PluginSettingContribution = {
      key: 'region',
      title: 'Region',
      type: 'string',
      default: 'us'
    }
    const workerSecret: PluginSettingContribution = {
      key: 'workerSecret',
      title: 'Worker secret',
      type: 'string',
      secret: true
    }
    const requestSettings = vi
      .fn()
      .mockResolvedValueOnce({ fields: [region, workerSecret], actions: [] })
      .mockRejectedValueOnce(new Error('worker form failed'))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only what resolvePluginSettings reads.
    const service = {
      findValidPlugin: () => plugin,
      findApprovedPlugin: () => plugin,
      getGrantedCapabilities: () => ['settings:own', 'secrets:own'],
      eventDelivery: { ensureWorker: vi.fn(async () => ({ requestSettings })) },
      options: { userDataPath: directory }
    } as unknown as PluginService
    const store = new PluginKvStore(directory, key, 'settings.json')

    await resolvePluginSettings(service, key)
    const accepted = hostServices(directory, plugin)
    expect(accepted.settings.set(key, 'workerSecret', 'plain')).toEqual({
      ok: false,
      error: 'workerSecret belongs in the secret store'
    })
    expect(accepted.settings.set(key, 'region', 'eu')).toEqual({ ok: true })
    expect(store.getAll()).toEqual({ region: 'eu' })

    await resolvePluginSettings(service, key)
    expect(readRuntimeSettingSecretKeys(plugin)).toEqual(['workerSecret'])
    const remembered = hostServices(directory, plugin)
    expect(remembered.settings.set(key, 'workerSecret', 'plain')).toEqual({
      ok: false,
      error: 'workerSecret belongs in the secret store'
    })
    expect(store.getAll()).toEqual({ region: 'eu' })
    expect(remembered.settings.getAll(key)).toEqual({ base: 'manifest', region: 'eu' })
  })

  it('keeps remembered worker secret keys when the form request times out', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-settings-'))
    directories.push(directory)
    const key = 'acme.timed-out-form-secrets'
    const manifestSecret: PluginSettingContribution = {
      key: 'manifestSecret',
      title: 'Manifest secret',
      type: 'string',
      secret: true
    }
    const hiddenDynamic: PluginSettingContribution = {
      key: 'region',
      title: 'Region',
      type: 'string',
      dynamicOptions: true,
      visibleWhen: { key: 'base', equals: 'hidden' }
    }
    const plugin = pluginAt('/plugins/timed-out', key, [base, manifestSecret, hiddenDynamic])
    const workerSecret: PluginSettingContribution = {
      key: 'workerSecret',
      title: 'Worker secret',
      type: 'string',
      secret: true
    }
    const requestSettings = vi
      .fn()
      .mockResolvedValueOnce({ fields: [workerSecret], actions: [] })
      .mockImplementationOnce(() => new Promise(() => undefined))
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: test double implements only what resolvePluginSettings reads.
    const service = {
      findValidPlugin: () => plugin,
      findApprovedPlugin: () => plugin,
      getGrantedCapabilities: () => ['settings:own', 'secrets:own'],
      eventDelivery: { ensureWorker: vi.fn(async () => ({ requestSettings })) },
      options: { userDataPath: directory }
    } as unknown as PluginService

    await resolvePluginSettings(service, key)
    expect(readRuntimeSettingSecretKeys(plugin)).toEqual(['manifestSecret', 'workerSecret'])

    vi.useFakeTimers()
    try {
      const pending = resolvePluginSettings(service, key)
      await vi.advanceTimersByTimeAsync(1600)
      const resolved = await pending
      expect(resolved.fields.map((field) => field.key)).toEqual([
        'base',
        'manifestSecret',
        'region'
      ])
    } finally {
      vi.useRealTimers()
    }
    expect(readRuntimeSettingDefaults(plugin)).toEqual({ base: 'manifest' })
    expect(readRuntimeSettingSecretKeys(plugin)).toEqual(['manifestSecret', 'workerSecret'])
  })

  it('does not let an older resolution replace newer defaults', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-settings-'))
    directories.push(directory)
    const key = 'acme.race-resolution'
    const plugin = pluginAt('/plugins/race', key)
    const region = (value: string): PluginSettingContribution => ({
      key: 'region',
      title: 'Region',
      type: 'string',
      default: value
    })
    let releaseOld: (value: { fields: PluginSettingContribution[]; actions: [] }) => void = () =>
      undefined
    const oldForm = new Promise<{ fields: PluginSettingContribution[]; actions: [] }>((resolve) => {
      releaseOld = resolve
    })
    let call = 0
    const ensureWorker = vi.fn(async () => {
      const current = ++call
      return {
        requestSettings: vi.fn(async () =>
          current === 1 ? oldForm : { fields: [region('new')], actions: [] }
        )
      }
    })
    const service = {
      findValidPlugin: () => plugin,
      findApprovedPlugin: () => plugin,
      getGrantedCapabilities: () => ['settings:own'],
      eventDelivery: { ensureWorker },
      options: { userDataPath: directory }
    } as unknown as PluginService

    const older = resolvePluginSettings(service, key)
    const newer = await resolvePluginSettings(service, key)
    expect(newer.fields.map((field) => field.key)).toEqual(['base', 'region'])
    expect(readRuntimeSettingDefaults(plugin)).toEqual({ base: 'manifest', region: 'new' })

    releaseOld({ fields: [region('old')], actions: [] })
    await older
    expect(readRuntimeSettingDefaults(plugin)).toEqual({ base: 'manifest', region: 'new' })
  })

  it('does not let an older fallback replace newer defaults', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'orca-settings-'))
    directories.push(directory)
    const key = 'acme.race-fallback'
    const plugin = pluginAt('/plugins/race-fallback', key)
    const region: PluginSettingContribution = {
      key: 'region',
      title: 'Region',
      type: 'string',
      default: 'new'
    }
    let releaseOld: (value: null) => void = () => undefined
    let call = 0
    const ensureWorker = vi.fn(async () => {
      if (++call === 1) {
        return new Promise<null>((resolve) => {
          releaseOld = resolve
        })
      }
      return {
        requestSettings: vi.fn(async () => ({ fields: [region], actions: [] }))
      }
    })
    const service = {
      findValidPlugin: () => plugin,
      findApprovedPlugin: () => plugin,
      getGrantedCapabilities: () => ['settings:own'],
      eventDelivery: { ensureWorker },
      options: { userDataPath: directory }
    } as unknown as PluginService

    const older = resolvePluginSettings(service, key)
    await resolvePluginSettings(service, key)
    expect(readRuntimeSettingDefaults(plugin)).toEqual({ base: 'manifest', region: 'new' })

    releaseOld(null)
    await older
    expect(readRuntimeSettingDefaults(plugin)).toEqual({ base: 'manifest', region: 'new' })
  })
})
