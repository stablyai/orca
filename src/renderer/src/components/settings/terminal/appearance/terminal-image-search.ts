import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../../search/settings-search-keywords'

/** The Rendering group's image rows: inline images, then pasted and dropped image previews. */
export const getTerminalImageSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.TerminalRenderingSection.08db7947d8',
      'Inline images'
    ),
    description: translate(
      'auto.components.settings.TerminalRenderingSection.fffab5890b',
      'Display images directly in the terminal using SIXEL, iTerm2 (IIP), and Kitty graphics protocols.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword('components.settings.terminal.search.image', 'image'),
      ...translateSearchKeyword('components.settings.terminal.search.images', 'images'),
      ...translateSearchKeyword('components.settings.terminal.search.inline', 'inline', {
        aliases: ['sixel', 'iterm', 'iip', 'kitty']
      }),
      ...translateSearchKeyword('auto.components.settings.terminal.search.7d924d870d', 'graphics'),
      ...translateSearchKeyword('components.settings.terminal.search.picture', 'picture')
    ]
  },
  {
    title: translate('terminal.recentImages.setting', 'Pasted and dropped image previews'),
    description: translate(
      'terminal.recentImages.settingDescription',
      'Show recent local images in the pane header after you paste or drop them.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.clipboard.search.5fb3512e8c',
        'paste'
      ),
      ...translateSearchKeyword('components.settings.terminal.search.drop', 'drop'),
      ...translateSearchKeyword('components.settings.terminal.search.image', 'image'),
      ...translateSearchKeyword('auto.components.settings.terminal.search.7718d70356', 'preview')
    ]
  }
])
