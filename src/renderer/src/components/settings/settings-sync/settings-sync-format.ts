import type { Translate } from '@/i18n/use-translate'
import type {
  SettingsSyncCategory,
  SettingsSyncPlatform,
  SettingsSyncStatus
} from '../../../../../shared/settings-sync/settings-sync-types'

const dateTimeFormatCache = new Map<string, Intl.DateTimeFormat>()

function getDateTimeFormat(locale: string): Intl.DateTimeFormat {
  let formatter = dateTimeFormatCache.get(locale)
  if (!formatter) {
    if (dateTimeFormatCache.size >= 8) {
      dateTimeFormatCache.clear()
    }
    formatter = new Intl.DateTimeFormat(locale, {
      dateStyle: 'medium',
      timeStyle: 'short'
    })
    dateTimeFormatCache.set(locale, formatter)
  }
  return formatter
}

export function formatSyncPlatform(platform: SettingsSyncPlatform | null): string | null {
  if (platform === 'darwin') {
    return 'macOS'
  }
  if (platform === 'win32') {
    return 'Windows'
  }
  if (platform === 'linux') {
    return 'Linux'
  }
  return null
}

export function formatSyncTimestamp(
  timestamp: number | null | undefined,
  locale: string
): string | null {
  if (typeof timestamp !== 'number' || !Number.isFinite(timestamp) || timestamp <= 0) {
    return null
  }
  const date = new Date(timestamp)
  if (!Number.isFinite(date.getTime())) {
    return null
  }
  return getDateTimeFormat(locale).format(date)
}

export function formatSyncDeviceLine(
  updatedBy: SettingsSyncStatus['lastRemoteUpdatedBy'],
  updatedAt: number | null | undefined,
  locale: string,
  currentClientId?: string | null,
  t?: Translate
): string | null {
  const isSelf =
    Boolean(currentClientId) &&
    Boolean(updatedBy?.clientId) &&
    updatedBy?.clientId === currentClientId
  const machine = updatedBy?.machineLabel?.trim() || null
  const platform = formatSyncPlatform(updatedBy?.platform ?? null)
  const selfLabel = t ? t('settings.settingsSync.thisComputer', 'This computer') : 'This computer'
  const device = isSelf
    ? machine
      ? `${selfLabel} (${machine})`
      : selfLabel
    : machine && platform
      ? `${machine} (${platform})`
      : machine || platform || null
  const timestamp = formatSyncTimestamp(updatedAt, locale)
  if (!device && !timestamp) {
    return null
  }
  return [device, timestamp].filter(Boolean).join(' · ')
}

export function formatSyncValue(value: unknown, t: Translate): string {
  if (value === undefined) {
    return t('settings.settingsSync.value.default', 'Default')
  }
  if (value === null) {
    return t('settings.settingsSync.value.none', 'None')
  }
  if (typeof value === 'boolean') {
    return value
      ? t('settings.settingsSync.value.on', 'On')
      : t('settings.settingsSync.value.off', 'Off')
  }
  if (typeof value === 'number') {
    return String(value)
  }
  if (typeof value === 'string') {
    if (!value) {
      return t('settings.settingsSync.value.empty', 'Empty')
    }
    return value.length > 44 ? `${value.slice(0, 41)}…` : value
  }
  if (Array.isArray(value)) {
    if (value.length === 0) {
      return t('settings.settingsSync.value.none', 'None')
    }
    if (value.every((v) => typeof v === 'string')) {
      const joined = value.join(', ')
      return joined.length > 48 ? `${joined.slice(0, 45)}…` : joined
    }
    const labels = value
      .map((item) => {
        if (!item || typeof item !== 'object') {
          return null
        }
        const nameVal: unknown = Reflect.get(item, 'name')
        if (typeof nameVal === 'string' && nameVal.trim()) {
          return nameVal.trim()
        }
        const termVal: unknown = Reflect.get(item, 'term')
        if (typeof termVal === 'string' && termVal.trim()) {
          const heardAsVal: unknown = Reflect.get(item, 'heardAs')
          return typeof heardAsVal === 'string' && heardAsVal.trim()
            ? `${termVal.trim()} (${heardAsVal.trim()})`
            : termVal.trim()
        }
        const labelVal: unknown = Reflect.get(item, 'label')
        if (typeof labelVal === 'string' && labelVal.trim()) {
          return labelVal.trim()
        }
        return null
      })
      .filter((item): item is string => item !== null)
    if (labels.length === value.length) {
      const joined = labels.join(', ')
      return joined.length > 48 ? `${joined.slice(0, 45)}…` : joined
    }
    return t('settings.settingsSync.value.itemsCount', '{{count}} items', {
      count: value.length,
      defaultValue_one: '1 item'
    })
  }
  if (typeof value === 'object') {
    const entries = Object.entries(value as Record<string, unknown>)
    if (entries.length === 0) {
      return t('settings.settingsSync.value.none', 'None')
    }
    const summary = entries
      .slice(0, 2)
      .map(([k, v]) => `${k}: ${typeof v === 'object' ? '…' : String(v)}`)
      .join(', ')
    if (entries.length <= 2 && summary.length <= 48) {
      return summary
    }
    return t('settings.settingsSync.value.fieldsCount', '{{count}} fields', {
      count: entries.length,
      defaultValue_one: '1 field'
    })
  }
  return String(value)
}

export function formatSyncBytes(bytes: number): string {
  if (bytes < 1024) {
    return `${bytes} B`
  }
  const kb = bytes / 1024
  return kb < 10 ? `${kb.toFixed(1)} KB` : `${Math.round(kb)} KB`
}

export function getSyncCategoryLabel(category: SettingsSyncCategory, t: Translate): string {
  switch (category) {
    case 'appearance':
      return t('settings.settingsSync.category.appearance', 'Appearance & layout')
    case 'terminal':
      return t('settings.settingsSync.category.terminal', 'Terminal')
    case 'editor':
      return t('settings.settingsSync.category.editor', 'Editor, diff & source control')
    case 'agents':
      return t('settings.settingsSync.category.agents', 'Agents & chat')
    case 'workflows':
      return t('settings.settingsSync.category.workflows', 'Workflows, notifications & voice')
    case 'keybindings':
      return t('settings.settingsSync.category.keybindings', 'Keyboard shortcuts')
  }
}
