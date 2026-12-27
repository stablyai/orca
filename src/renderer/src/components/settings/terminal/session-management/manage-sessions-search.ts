import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const getManageSessionsSearchEntries = createLocalizedCatalog(() => [
  {
    title: translate('auto.components.settings.terminal.search.bf8746544c', 'Manage sessions'),
    description: translate(
      'auto.components.settings.terminal.search.f72abc493c',
      'Stop sessions, clear saved scrollback or restart the daemon to recover frozen terminals.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.terminal.search.f35400f7e8', 'daemon'],
      ['auto.components.settings.terminal.search.9f2dda133c', 'pty'],
      ['auto.components.settings.terminal.search.d802a578bf', 'sessions'],
      ['auto.components.settings.terminal.search.a8d2784214', 'manage'],
      ['auto.components.settings.terminal.search.a3e5297c10', 'kill'],
      ['auto.components.settings.terminal.search.920573d65b', 'kill all'],
      ['auto.components.settings.terminal.search.456da64d4d', 'clear'],
      ['auto.components.settings.terminal.search.3982d88725', 'history'],
      ['auto.components.settings.terminal.search.cde233f5da', 'scrollback'],
      ['auto.components.settings.terminal.search.6892fb1019', 'restart'],
      ['auto.components.settings.terminal.search.f66a7cf715', 'terminal'],
      ['auto.components.settings.terminal.search.0a05629060', 'recover'],
      ['auto.components.settings.terminal.search.88561b3499', 'frozen'],
      ['auto.components.settings.terminal.search.d4daf4f612', 'unfreeze']
    ])
  }
])
