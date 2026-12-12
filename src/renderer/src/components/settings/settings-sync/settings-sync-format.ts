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
  locale: string
): string | null {
  const machine = updatedBy?.machineLabel?.trim() || null
  const platform = formatSyncPlatform(updatedBy?.platform ?? null)
  const device = machine && platform ? `${machine} (${platform})` : machine || platform || null
  const timestamp = formatSyncTimestamp(updatedAt, locale)
  if (!device && !timestamp) {
    return null
  }
  return [device, timestamp].filter(Boolean).join(' · ')
}

export function getSyncCategoryLabel(category: SettingsSyncCategory, t: Translate): string {
  switch (category) {
    case 'appearance':
      return t('settings.settingsSync.category.appearance', 'Appearance & layout')
    case 'terminal':
      return t('settings.settingsSync.category.terminal', 'Terminal')
    case 'editor':
      return t('settings.settingsSync.category.editor', 'Editor, diff & Git')
    case 'agents':
      return t('settings.settingsSync.category.agents', 'Agents & chat')
    case 'workflows':
      return t('settings.settingsSync.category.workflows', 'Workflows, notifications & voice')
    case 'keybindings':
      return t('settings.settingsSync.category.keybindings', 'Keyboard shortcuts')
  }
}
