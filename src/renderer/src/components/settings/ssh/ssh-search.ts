import { translate } from '@/i18n/i18n'
import type { Translate } from '@/i18n/use-translate'
import { searchKeywords } from '../search/settings-search-keywords'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'

export const SSH_SETTING_ANCHORS = {
  hosts: 'ssh-hosts',
  autoImport: 'ssh-auto-import',
  headerActions: 'ssh-host-actions'
} as const

export function getSshAutoImportSearchEntry(t: Translate = translate) {
  return {
    title: t('settings.ssh.autoImportTitle', 'Automatically add new SSH hosts'),
    description: t(
      'settings.ssh.autoImportDescription',
      'Turn off to choose which hosts to add from ~/.ssh/config. Orca still updates hosts you already imported.'
    ),
    keywords: searchKeywords(
      [
        ['auto.components.settings.ssh.search.3b12e064a4', 'import'],
        ['auto.components.settings.ssh.search.5220501141', 'config'],
        ['settings.ssh.autoImportSyncKeyword', 'sync']
      ],
      t
    )
  }
}

export const getSshPaneSearchEntries = createLocalizedCatalog(() => [
  { targetSectionId: SSH_SETTING_ANCHORS.autoImport, ...getSshAutoImportSearchEntry() },
  {
    targetSectionId: SSH_SETTING_ANCHORS.hosts,
    title: translate('auto.components.settings.ssh.search.53ae83cb55', 'SSH connections'),
    description: translate('auto.components.settings.ssh.search.74c6d90d78', 'Manage SSH hosts.'),
    keywords: searchKeywords([
      ['auto.components.settings.ssh.search.7efd17e816', 'ssh'],
      ['auto.components.settings.ssh.search.d4bcd497c7', 'remote'],
      ['auto.components.settings.ssh.search.f9493b80c0', 'server'],
      ['auto.components.settings.ssh.search.237b391f7c', 'connection'],
      ['auto.components.settings.ssh.search.8fb1cc87cc', 'host']
    ])
  },
  {
    targetSectionId: SSH_SETTING_ANCHORS.headerActions,
    title: translate('auto.components.settings.ssh.search.004ef87a84', 'Add SSH target'),
    description: translate('auto.components.settings.ssh.search.62826efbe9', 'Add a new SSH host.'),
    keywords: searchKeywords([
      ['auto.components.settings.ssh.search.7efd17e816', 'ssh'],
      ['auto.components.settings.ssh.search.f7b6383aec', 'add'],
      ['auto.components.settings.ssh.search.00d1fda01a', 'new'],
      ['auto.components.settings.ssh.search.09395490af', 'target'],
      ['auto.components.settings.ssh.search.8fb1cc87cc', 'host'],
      ['auto.components.settings.ssh.search.f9493b80c0', 'server']
    ])
  },
  {
    targetSectionId: SSH_SETTING_ANCHORS.headerActions,
    title: translate('auto.components.settings.ssh.search.893c8717f2', 'Import from SSH config'),
    description: translate(
      'auto.components.settings.ssh.search.7f251a45a8',
      'Import hosts from ~/.ssh/config.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.ssh.search.7efd17e816', 'ssh'],
      ['auto.components.settings.ssh.search.3b12e064a4', 'import'],
      ['auto.components.settings.ssh.search.5220501141', 'config'],
      ['auto.components.settings.ssh.search.2cd40ba0d0', 'hosts']
    ])
  },
  {
    targetSectionId: SSH_SETTING_ANCHORS.hosts,
    title: translate('auto.components.settings.ssh.search.50416e3809', 'Test connection'),
    description: translate(
      'auto.components.settings.ssh.search.96ca5d9a0b',
      'Test connectivity to an SSH target.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.ssh.search.7efd17e816', 'ssh'],
      ['auto.components.settings.ssh.search.8cb870b109', 'test'],
      ['auto.components.settings.ssh.search.237b391f7c', 'connection'],
      ['auto.components.settings.ssh.search.d41f296f64', 'ping']
    ])
  }
])
