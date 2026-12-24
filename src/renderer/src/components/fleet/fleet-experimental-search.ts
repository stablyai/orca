import type { SettingsSearchEntry } from '../settings/search/settings-search'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../settings/search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getFleetExperimentalSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate('fleet.settings.title', 'Fleet'),
  description: translate(
    'fleet.settings.description',
    'A page for the hosts and pools this Orca places workers on: their state, room and workers, with drain, move and budget actions. Also on the paired phone.'
  ),
  keywords: searchKeywords([
    ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
    ['fleet.settings.keywordHosts', 'hosts'],
    ['fleet.settings.keywordPools', 'pools'],
    ['fleet.settings.keywordWorkers', 'workers']
  ]),
  targetSectionId: 'fleet-dashboard'
}))

export const getWorkerFleetExperimentalSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate('fleet.settings.workerFleetTitle', 'Worker fleet'),
    description: translate(
      'fleet.settings.workerFleetDescription',
      'Watch paired hosts that run workers: notice when one is lost or asleep, hold its work on wake, resume or move workers to another host, pick hosts with room, and hand workers a login. Off, --on workers run as before.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.experimental.search.0d24759f14', 'experimental'],
      ['fleet.settings.keywordHosts', 'hosts'],
      ['fleet.settings.keywordWorkers', 'workers'],
      ['fleet.settings.keywordMove', 'move']
    ]),
    targetSectionId: 'worker-fleet'
  })
)
