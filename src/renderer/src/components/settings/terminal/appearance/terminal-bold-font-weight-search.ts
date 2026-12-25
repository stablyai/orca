import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translateSearchKeyword } from '../../search/settings-search-keywords'

/** The Advanced typography "Bold font weight" row, shared by search and the row itself. */
export const getTerminalBoldFontWeightSearchEntry = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.TerminalAdvancedTypographyControls.f40f6ef17c',
      'Bold font weight'
    ),
    description: translate(
      'auto.components.settings.TerminalAdvancedTypographyControls.0e0d1ee15a',
      'Some fonts use the same face for several weights. If bold looks unchanged, lower the regular weight or switch fonts.'
    ),
    keywords: [
      ...translateSearchKeyword('auto.components.settings.terminal.search.f66a7cf715', 'terminal'),
      ...translateSearchKeyword(
        'auto.components.settings.terminal.search.103cdb862f',
        'typography'
      ),
      ...translateSearchKeyword('auto.components.settings.terminal.search.20ce287cc6', 'weight'),
      ...translateSearchKeyword('components.settings.terminal.search.bold', 'bold')
    ]
  }
])
