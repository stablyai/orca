import type { PluginJsonValue } from '../../../shared/plugins/workers/plugin-host-api-storage-schemas'
import { pluginSettingValueIssue } from '../../../shared/plugins/contributions/plugin-settings-contribution'
import {
  pluginSettingDefaults,
  type PluginDeclaredSettingsSnapshot
} from '../../../shared/plugins/contributions/plugin-settings-values'
import { getPluginsDataDir, type ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { PluginKvStore } from './plugin-storage-store'
import type { PluginService } from '../plugin-service'

type SettingsHost = {
  findValidPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
  userDataPath: string
  /** Tells open panels and a running worker that `key` changed. */
  dataChanged: (pluginKey: string, key: string) => void
}

export function pluginDeclaredSettingsHost(service: PluginService): SettingsHost {
  return {
    findValidPlugin: (pluginKey) => service.findValidPlugin(pluginKey),
    userDataPath: service.options.userDataPath,
    dataChanged: (pluginKey, key) => service.panelBridge.dataChanged(pluginKey, 'settings', key)
  }
}

function store(host: SettingsHost, pluginKey: string): PluginKvStore {
  return new PluginKvStore(getPluginsDataDir(host.userDataPath), pluginKey, 'settings.json')
}

/** What Orca's Settings shows under a plugin; null when it declares none. */
export function readPluginDeclaredSettings(
  host: SettingsHost,
  pluginKey: string,
  options?: { failWhenUnreadable: true }
): PluginDeclaredSettingsSnapshot | null {
  const settings = host.findValidPlugin(pluginKey)?.manifest.contributes.settings ?? []
  if (settings.length === 0) {
    return null
  }
  const settingsStore = store(host, pluginKey)
  const stored = options?.failWhenUnreadable
    ? settingsStore.getAllOrThrow()
    : settingsStore.getAll()
  const values = pluginSettingDefaults(settings)
  for (const setting of settings) {
    if (Object.hasOwn(stored, setting.key)) {
      values[setting.key] = stored[setting.key]
    }
  }
  return { settings, values }
}

/** The person's edit in Settings; `null` goes back to the default. Only declared keys. */
export function writePluginDeclaredSetting(
  host: SettingsHost,
  pluginKey: string,
  key: string,
  value: PluginJsonValue
): { ok: true } | { ok: false; error: string } {
  const setting = host
    .findValidPlugin(pluginKey)
    ?.manifest.contributes.settings.find((entry) => entry.key === key)
  if (!setting) {
    return { ok: false, error: `the plugin declares no setting ${key}` }
  }
  const settings = store(host, pluginKey)
  if (value === null) {
    const deleted = settings.delete(key)
    if (!deleted.ok) {
      return deleted
    }
  } else {
    const issue = pluginSettingValueIssue(setting, value)
    if (issue) {
      return { ok: false, error: `${setting.title} ${issue}` }
    }
    const written = settings.set(key, value)
    if (!written.ok) {
      return written
    }
  }
  host.dataChanged(pluginKey, key)
  return { ok: true }
}
