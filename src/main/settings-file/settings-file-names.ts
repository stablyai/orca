import {
  fromSettingsFileValue,
  isPortableSettingKey,
  isValidPortableSetting,
  PORTABLE_SETTING_KEYS,
  portableSettingName,
  portableSettingNamed,
  toSettingsFileValue,
  type PortableSettingKey
} from '../../shared/settings/settings-file/portable-settings'

/** What the file holds, by the names and words written in it. */
export type SettingsFileEntries = ReadonlyMap<string, unknown>
/** The same by Orca's own keys and values, which is all the rest of Orca and the profile see. */
export type SettingsFileValues = ReadonlyMap<string, unknown>

/** The first builds with the file used Orca's own keys and values, so those are still read. */
function settingsFileValues(entries: SettingsFileEntries): SettingsFileValues {
  const values = new Map<string, unknown>()
  for (const key of PORTABLE_SETTING_KEYS) {
    const name = portableSettingName(key)
    if (entries.has(name)) {
      values.set(key, fromSettingsFileValue(key, entries.get(name)))
    } else if (entries.has(key)) {
      values.set(key, entries.get(key))
    }
  }
  return values
}

export type SettingsFileRename = { from: string; to: string; value: unknown }

/** Entries under an old name, with what replaces them. */
function settingsFileRenames(entries: SettingsFileEntries): SettingsFileRename[] {
  return PORTABLE_SETTING_KEYS.filter((key) => entries.has(key)).map((key) => ({
    from: key,
    to: portableSettingName(key),
    value: toSettingsFileValue(key, entries.get(key))
  }))
}

export function settingsFileEdits(
  edits: ReadonlyMap<PortableSettingKey, unknown>
): Map<string, unknown> {
  return new Map(
    [...edits].map(([key, value]) => [portableSettingName(key), toSettingsFileValue(key, value)])
  )
}

/** Everything known from one version of the file's text. */
export type SettingsFileContent = {
  text: string
  values: SettingsFileValues
  renames: SettingsFileRename[]
  unused: { ignoredKeys: string[]; invalidKeys: string[] }
}

export function settingsFileContent(
  text: string,
  entries: SettingsFileEntries
): SettingsFileContent {
  return {
    text,
    values: settingsFileValues(entries),
    renames: settingsFileRenames(entries),
    unused: unusedSettingsFileKeys(entries)
  }
}

/** Names in the file that have no effect, to explain why. */
function unusedSettingsFileKeys(entries: SettingsFileEntries): {
  ignoredKeys: string[]
  invalidKeys: string[]
} {
  const values = settingsFileValues(entries)
  const ignoredKeys: string[] = []
  const invalidKeys: string[] = []
  for (const name of entries.keys()) {
    const replaced = isPortableSettingKey(name) && entries.has(portableSettingName(name))
    const key = portableSettingNamed(name) ?? (isPortableSettingKey(name) ? name : undefined)
    if (key && !replaced) {
      if (!isValidPortableSetting(key, values.get(key))) {
        invalidKeys.push(name)
      }
    } else if (name !== '$schema') {
      ignoredKeys.push(name)
    }
  }
  return { ignoredKeys, invalidKeys }
}
