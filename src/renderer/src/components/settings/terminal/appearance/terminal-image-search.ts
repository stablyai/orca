import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { searchKeywords } from '../../search/settings-search-keywords'

/** The Rendering group's image rows: inline images, then image previews in pane headers. */
export const getTerminalImageSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.TerminalRenderingSection.08db7947d8',
      'Inline images'
    ),
    description: translate(
      'auto.components.settings.TerminalRenderingSection.fffab5890b',
      'Display SIXEL, iTerm2 (IIP) and Kitty graphics in terminals.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['components.settings.terminal.search.image', 'image'],
      ['components.settings.terminal.search.images', 'images'],
      [
        'components.settings.terminal.search.inline',
        'inline',
        { aliases: ['sixel', 'iterm', 'iip', 'kitty'] }
      ],
      ['auto.components.settings.terminal.search.7d924d870d', 'graphics'],
      ['components.settings.terminal.search.picture', 'picture']
    ])
  },
  {
    title: translate('terminal.recentImages.setting', 'Image previews in pane headers'),
    description: translate(
      'terminal.recentImages.settingDescription',
      'Show recent local images you paste or drop.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.clipboard.search.5fb3512e8c', 'paste'],
      ['components.settings.terminal.search.drop', 'drop'],
      ['components.settings.terminal.search.image', 'image'],
      ['auto.components.settings.terminal.search.7718d70356', 'preview']
    ])
  }
])
