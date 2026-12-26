import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { searchKeywords } from '../../search/settings-search-keywords'

export const getGeneralProjectRuntimeSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate(
      'auto.components.settings.general.search.a361519c97',
      'Default project runtime'
    ),
    description: translate(
      'auto.components.settings.general.search.defaultProjectRuntimeDescription',
      'Choose the runtime inherited by local Windows projects.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.projectRuntime', 'project runtime'],
      ['auto.components.settings.general.search.runtime', 'runtime'],
      ['auto.components.settings.general.search.windowsHost', 'windows host'],
      ['auto.components.settings.general.search.wsl', 'wsl'],
      ['auto.components.settings.general.search.distro', 'distro'],
      ['auto.components.settings.general.search.execution', 'execution']
    ])
  }
])
