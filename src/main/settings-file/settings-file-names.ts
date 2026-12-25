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

const newValue = (entries: SettingsFileEntries, key: PortableSettingKey): unknown =>
  fromSettingsFileValue(key, entries.get(portableSettingName(key)))

/** Someone following the docs may have put a new word on an old line. */
function oldValue(entries: SettingsFileEntries, key: PortableSettingKey): unknown {
  const value = entries.get(key)
  return isValidPortableSetting(key, value) ? value : fromSettingsFileValue(key, value)
}

/** The first builds with the file used Orca's own keys and values, so those are still read. The new
 *  name wins, unless its value is unusable and the old one's is not. */
function usesOldLine(entries: SettingsFileEntries, key: PortableSettingKey): boolean {
  return (
    entries.has(key) &&
    (!entries.has(portableSettingName(key)) ||
      (!isValidPortableSetting(key, newValue(entries, key)) &&
        isValidPortableSetting(key, oldValue(entries, key))))
  )
}

function settingsFileValues(entries: SettingsFileEntries): SettingsFileValues {
  const values = new Map<string, unknown>()
  for (const key of PORTABLE_SETTING_KEYS) {
    if (usesOldLine(entries, key)) {
      values.set(key, oldValue(entries, key))
    } else if (entries.has(portableSettingName(key))) {
      values.set(key, newValue(entries, key))
    }
  }
  return values
}

export type SettingsFileRename = { from: string; to: string; value: unknown }

/** Entries under an old name, with what replaces them. */
function settingsFileRenames(entries: SettingsFileEntries): SettingsFileRename[] {
  return PORTABLE_SETTING_KEYS.filter(
    (key) =>
      entries.has(key) && !(entries.has(portableSettingName(key)) && usesOldLine(entries, key))
  ).map((key) => ({
    from: key,
    to: portableSettingName(key),
    value: toSettingsFileValue(key, oldValue(entries, key))
  }))
}

/** Also removes any old line, which would otherwise take over if the new one were removed. */
export function settingsFileEdits(
  edits: ReadonlyMap<PortableSettingKey, unknown>
): Map<string, unknown> {
  return new Map(
    [...edits].flatMap(([key, value]): [string, unknown][] => [
      [portableSettingName(key), toSettingsFileValue(key, value)],
      [key, undefined]
    ])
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
  const ignoredKeys: string[] = []
  const invalidKeys: string[] = []
  for (const name of entries.keys()) {
    const key = portableSettingNamed(name)
    const oldKey = isPortableSettingKey(name) && usesOldLine(entries, name) ? name : undefined
    if (key || oldKey) {
      const valid = key
        ? isValidPortableSetting(key, newValue(entries, key))
        : oldKey && isValidPortableSetting(oldKey, oldValue(entries, oldKey))
      if (!valid) {
        invalidKeys.push(name)
      }
    } else if (name !== '$schema') {
      ignoredKeys.push(name)
    }
  }
  return { ignoredKeys, invalidKeys }
}
