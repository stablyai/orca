import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import type { SettingsSearchEntry } from '../../search/settings-search'
import { searchKeywords } from '../../search/settings-search-keywords'

export function getRemotePathMappingsTitle(t: Translate = translate): string {
  return t('settings.browser.remotePathMappings.title', 'Remote file path mappings')
}

export function getRemotePathMappingsDescription(t: Translate = translate): string {
  return t(
    'settings.browser.remotePathMappings.description',
    'Map remote host folders to local synced folders on this computer so file links can open your local copy. Saved on this computer only.'
  )
}

export const getRemotePathMappingsSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: getRemotePathMappingsTitle(translate),
  description: getRemotePathMappingsDescription(translate),
  keywords: searchKeywords([
    ['settings.browser.remotePathMappings.keywords.remote', 'remote'],
    ['settings.browser.remotePathMappings.keywords.pathMapping', 'path mapping'],
    ['settings.browser.remotePathMappings.keywords.localCopy', 'local copy'],
    ['settings.browser.remotePathMappings.keywords.openOnThisComputer', 'open on this computer'],
    [
      'settings.browser.remotePathMappings.keywords.syncedFolder',
      'synced folder',
      { aliases: ['google drive', 'dropbox', 'onedrive', 'icloud', 'syncthing'] }
    ],
    ['settings.browser.remotePathMappings.keywords.fileLinks', 'file links'],
    ['settings.browser.remotePathMappings.keywords.prefix', 'prefix']
  ])
}))
