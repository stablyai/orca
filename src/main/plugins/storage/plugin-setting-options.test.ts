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

function pluginAt(rootDir = '/plugins/notes'): ValidDiscoveredPlugin {
  return {
    pluginKey,
    rootDir,
    consentFingerprint: 'f',
    contentHash: 'h',
    isDev: false,
    manifest: {
      manifestVersion: 2,
      execution: 'trusted-worker',
      main: 'main.js',
      contributes: { settings: [base] }
    } as unknown as ValidDiscoveredPlugin['manifest']
  }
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

    const services = bindPluginHostServices({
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
    expect(services.settings.getAll(pluginKey)).toEqual({ base: 'manifest', region: 'us' })

    const store = new PluginKvStore(directory, pluginKey, 'settings.json')
    await store.set('region', 'eu')
    await store.set('token', 'plain')
    expect(services.settings.getAll(pluginKey)).toEqual({ base: 'manifest', region: 'eu' })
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
})
