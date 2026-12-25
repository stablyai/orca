import { PLUGIN_SETTING_SCOPE_ID } from '../../../shared/plugins/workers/plugin-setting-options-protocol'
import {
  PLUGIN_STORAGE_KEY_LIMIT,
  type PluginJsonValue
} from '../../../shared/plugins/workers/plugin-host-api-storage-schemas'
import {
  PLUGIN_SETTING_LIMIT,
  pluginSettingValueIssue,
  type PluginSettingContribution
} from '../../../shared/plugins/contributions/plugin-settings-contribution'
import {
  pluginSettingState,
  pluginSettingDefaults,
  type PluginDeclaredSettingsSnapshot
} from '../../../shared/plugins/contributions/plugin-settings-values'
import { getPluginsDataDir, type ValidDiscoveredPlugin } from '../discovery/plugin-discovery'
import { PluginKvStore } from './plugin-storage-store'

type SettingsHost = {
  fields?: readonly PluginSettingContribution[]
  findValidPlugin: (pluginKey: string) => ValidDiscoveredPlugin | null
  userDataPath: string
  /** Tells open panels and a running worker that `key` changed. */
  dataChanged: (pluginKey: string, key: string) => void
}

function store(host: Pick<SettingsHost, 'userDataPath'>, pluginKey: string): PluginKvStore {
  return new PluginKvStore(getPluginsDataDir(host.userDataPath), pluginKey, 'settings.json')
}

// Persisted overrides keep a slot across roster changes, including when the worker is offline.
function settingsWithSavedScopes(
  fields: readonly PluginSettingContribution[],
  stored: Record<string, PluginJsonValue>
): PluginSettingContribution[] {
  const bases = fields.filter((field) => !field.key.includes('/'))
  const dynamic = new Map(
    bases.filter((field) => field.dynamicOptions).map((field) => [field.key, field])
  )
  if (!dynamic.size) {
    return bases
  }
  const saved = new Map<string, PluginSettingContribution>()
  for (const [key, value] of Object.entries(stored)) {
    const separator = key.indexOf('/')
    const parent = dynamic.get(key.slice(0, separator))
    const scope = key.slice(separator + 1)
    if (
      !parent ||
      separator < 1 ||
      !PLUGIN_SETTING_SCOPE_ID.test(scope) ||
      typeof value !== 'string' ||
      !value ||
      value.length > 256
    ) {
      continue
    }
    saved.set(key, {
      key,
      title: `${parent.title} · ${scope}`,
      type: 'string',
      dynamicOptions: true
    })
  }
  const reserved = bases.filter((field) => !Object.hasOwn(stored, field.key)).length
  let available = Math.min(
    PLUGIN_SETTING_LIMIT - bases.length - saved.size,
    PLUGIN_STORAGE_KEY_LIMIT - Object.keys(stored).length - reserved
  )
  const visible = fields.filter((field) => {
    if (!field.key.includes('/') || saved.delete(field.key)) {
      return true
    }
    return available-- > 0
  })
  return [...visible, ...saved.values()]
}

/** What Orca's Settings shows under a plugin; null when it declares none. */
export function readPluginDeclaredSettings(
  host: Omit<SettingsHost, 'dataChanged'>,
  pluginKey: string
): PluginDeclaredSettingsSnapshot | null {
  const settings =
    host.fields ?? host.findValidPlugin(pluginKey)?.manifest.contributes.settings ?? []
  if (settings.length === 0) {
    return null
  }
  const stored = store(host, pluginKey).getAll()
  const visible = settingsWithSavedScopes(settings, stored)
  const values = pluginSettingDefaults(visible)
  for (const setting of visible) {
    if (!setting.secret && Object.hasOwn(stored, setting.key)) {
      values[setting.key] = stored[setting.key]
    }
  }
  const displayed = visible.map((field) => {
    if (!field.dynamicOptions || !field.enum || !field.key.includes('/')) {
      return field
    }
    const parent = values[field.key.split('/')[0]!]
    const inherited = typeof parent === 'string' ? field.enum.indexOf(parent) : -1
    return { ...field, placeholder: field.enumLabels?.[inherited] ?? field.placeholder }
  })
  return { settings: displayed, values }
}

/** The person's edit in Settings; `null` goes back to the default. Only declared keys. */
export function writePluginDeclaredSetting(
  host: SettingsHost,
  pluginKey: string,
  key: string,
  value: PluginJsonValue
): { ok: true } | { ok: false; error: string } {
  const fields = host.fields ?? host.findValidPlugin(pluginKey)?.manifest.contributes.settings ?? []
  const settings = store(host, pluginKey)
  const scoped = key.includes('/')
  const stored = scoped ? settings.getAllChecked() : undefined
  if (stored === null) {
    return { ok: false, error: 'Could not read stored plugin settings.' }
  }
  const allowed = stored ? settingsWithSavedScopes(fields, stored) : fields
  const setting = allowed.find((entry) => entry.key === key)
  if (!setting || setting.secret || (setting.dynamicOptions && value !== null && !setting.enum)) {
    return { ok: false, error: `the plugin declares no setting ${key}` }
  }
  if (value !== null) {
    const state = pluginSettingState(setting, {
      ...pluginSettingDefaults(fields),
      ...settings.getAll()
    })
    if (!state.visible || !state.enabled) {
      return { ok: false, error: 'Setting unavailable.' }
    }
    const issue = pluginSettingValueIssue(setting, value)
    if (issue) {
      return { ok: false, error: `${setting.title} ${issue}` }
    }
  }
  const written = value === null ? settings.delete(key) : settings.set(key, value)
  if (!written.ok) {
    return written
  }
  host.dataChanged(pluginKey, key)
  return { ok: true }
}
