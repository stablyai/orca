import type { SettingsSearchEntry } from '../search/settings-search'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'

export const getReduceVisualEffectsEntries = createLocalizedCatalog((): SettingsSearchEntry[] => [
  {
    title: translate('settings.appearance.reduceVisualEffects.08c854149e', 'Reduce visual effects'),
    description: translate(
      'settings.appearance.reduceVisualEffects.description',
      'Disable menu and dialog blur to improve performance. Window transparency turns off after restart.'
    ),
    keywords: searchKeywords([
      ['settings.appearance.reduceVisualEffects.keywords.blur', 'blur'],
      ['settings.appearance.reduceVisualEffects.keywords.transparency', 'transparency'],
      ['settings.appearance.reduceVisualEffects.keywords.performance', 'performance'],
      ['settings.appearance.reduceVisualEffects.keywords.remote', 'remote'],
      ['settings.appearance.reduceVisualEffects.keywords.gpu', 'gpu']
    ])
  },
  {
    settingsSearchTargetId: 'appearance-low-resource-mode',
    title: translate('settings.appearance.lowResourceMode.title', 'Low resource mode'),
    description: translate(
      'settings.appearance.lowResourceMode.description',
      'Reduce CPU use on remote desktops by stopping looping status animations, text fades and background blur.'
    ),
    keywords: searchKeywords([
      ['settings.appearance.reduceVisualEffects.keywords.performance', 'performance'],
      ['settings.appearance.reduceVisualEffects.keywords.remote', 'remote'],
      ['settings.appearance.reduceVisualEffects.keywords.gpu', 'gpu']
    ])
  }
])
