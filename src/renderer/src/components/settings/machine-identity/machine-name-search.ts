import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { searchKeywords } from '../search/settings-search-keywords'

export const getMachineNameSearchKeywords = createLocalizedCatalog(() =>
  searchKeywords([
    ['auto.components.settings.machine.name.search.machineName', 'machine name'],
    ['auto.components.settings.machine.name.search.machine', 'machine'],
    ['auto.components.settings.machine.name.search.hostname', 'hostname'],
    ['auto.components.settings.machine.name.search.computer', 'computer'],
    ['auto.components.settings.machine.name.search.rename', 'rename'],
    ['auto.components.settings.machine.name.search.name', 'name']
  ])
)

export const getMachineNameSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.machine.name.search.title', 'Machine name'),
    description: translate(
      'auto.components.settings.machine.name.search.description',
      'Choose the name other devices and hosts list this computer under.'
    ),
    keywords: getMachineNameSearchKeywords()
  }
])
