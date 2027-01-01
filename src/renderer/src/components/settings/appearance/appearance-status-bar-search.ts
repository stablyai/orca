import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import { translate } from '@/i18n/i18n'
import { searchKeywords } from '../search/settings-search-keywords'
import { getPlanUsageStatusBarToggles } from './appearance-status-bar-plan-usage-search'
import { getTokenUsageStatusBarToggles } from './appearance-status-bar-token-usage-search'
import type { StatusBarToggleEntry } from './status-bar-toggle-entry'

export const getStatusBarToggles = createLocalizedCatalog((): readonly StatusBarToggleEntry[] => [
  ...getTokenUsageStatusBarToggles(),
  ...getPlanUsageStatusBarToggles(),
  {
    id: 'trae',
    title: translate('auto.components.status.bar.StatusBar.traeUsageMenu', 'TRAE Usage'),
    description: translate(
      'settings.appearance.statusBar.traeToggleTitleDesc',
      'Show TRAE CLI credit balance in the status bar.'
    ),
    keywords: searchKeywords([
      ['settings.appearance.statusBar.traeKeywordStatusBar', 'status bar'],
      ['settings.appearance.statusBar.traeKeywordTrae', 'trae'],
      ['settings.appearance.statusBar.traeKeywordTraeCn', 'trae cn'],
      ['settings.appearance.statusBar.traeKeywordCredits', 'credits']
    ]),
    toggleDescription: translate(
      'settings.appearance.statusBar.traeToggleDescription',
      'Credit balance for TRAE CLI on this computer.'
    )
  },
  {
    id: 'ssh',
    title: translate('auto.components.settings.appearance.search.20b33a61c8', 'Remote hosts'),
    description: translate(
      'auto.components.settings.appearance.search.f17d66d0d2',
      'Show remote host connection status in the status bar.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
      ['auto.components.settings.appearance.search.6ecad74eb3', 'ssh'],
      ['auto.components.settings.appearance.search.a278406ed5', 'remote'],
      ['auto.components.settings.appearance.search.f4997e0f8a', 'connection'],
      ['auto.components.settings.appearance.search.fe192b060e', 'host']
    ]),
    toggleDescription: translate(
      'settings.appearance.statusBar.sshToggleDescription',
      'Connection status for SSH and remote Orca hosts.'
    )
  },
  {
    id: 'resource-usage',
    title: translate('auto.components.settings.appearance.search.b8dc238d07', 'Resource manager'),
    description: translate(
      'auto.components.settings.appearance.search.81ef5abc2f',
      'Check CPU, memory, terminals and workspace disk usage from the status bar.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
      ['auto.components.settings.appearance.search.c690a15849', 'resource'],
      ['auto.components.settings.appearance.search.9c4d5f0894', 'manager'],
      ['auto.components.settings.appearance.search.4355f18ac6', 'memory'],
      ['auto.components.settings.appearance.search.4ddbde4999', 'cpu'],
      ['auto.components.settings.appearance.search.96b4fb0064', 'terminal'],
      ['auto.components.settings.appearance.search.90bdc043ea', 'disk'],
      ['auto.components.settings.appearance.search.cb1cc62cf8', 'space']
    ]),
    toggleDescription: translate(
      'settings.appearance.statusBar.resourceUsageToggleDescription',
      'Open Resource Manager for CPU, memory, sessions, daemon controls and disk scans.'
    )
  },
  {
    id: 'ports',
    title: translate('auto.components.settings.appearance.search.cf409b6c4d', 'Ports'),
    description: translate(
      'auto.components.settings.appearance.search.0ececfa190',
      'Show live workspace ports in the status bar.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
      ['auto.components.settings.appearance.search.006e67b279', 'ports'],
      ['auto.components.settings.appearance.search.46d21eef62', 'localhost'],
      ['auto.components.settings.appearance.search.43cfba3b95', 'server'],
      ['auto.components.settings.appearance.search.dc02c8759d', 'workspace']
    ]),
    toggleDescription: translate(
      'settings.appearance.statusBar.portsToggleDescription',
      'See workspace ports and external listeners.'
    )
  },
  {
    id: 'git-blame',
    title: translate('settings.appearance.statusBar.gitBlameTitle', 'Git blame'),
    description: translate(
      'settings.appearance.statusBar.gitBlameDescription',
      'Show who last changed the cursor line in the status bar.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.appearance.search.896eb53fd4', 'status bar'],
      ['settings.appearance.statusBar.gitBlameKeywordBlame', 'blame'],
      ['settings.appearance.statusBar.gitBlameKeywordAuthor', 'author'],
      ['settings.appearance.statusBar.gitBlameKeywordCommit', 'commit']
    ]),
    toggleDescription: translate(
      'settings.appearance.statusBar.gitBlameToggleDescription',
      'See who last changed the current line and when. Click to open the commit.'
    )
  }
])
