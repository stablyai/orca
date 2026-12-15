import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import type { TopoCloudTeamPolicy } from '../../../../../shared/topo-profiles/topo-cloud-team-policy'
import { resolveAutomaticUpdateMode } from '../../../../../shared/updater/automatic-update-mode'
import type { SettingsSearchEntry } from '../search/settings-search'
import { translateSearchKeyword } from '../search/settings-search-keywords'
import { getAutomaticUpdatesSettingCopy } from './automatic-updates-copy'
import { getReleaseNotesSettingCopy } from './release-notes-setting-copy'
import { getUpdateDelayDescription, getUpdateDelayTitle } from './update-delay-copy'

export function isUpdateDelaySettingVisible(
  settings: Parameters<typeof resolveAutomaticUpdateMode>[0],
  teamPolicy:
    | Pick<
        TopoCloudTeamPolicy,
        'disableUpdates' | 'minimumVersion' | 'updateDelayDays' | 'forceUpdates'
      >
    | undefined
): boolean {
  // Without async appVersion, keep searchable when minimumVersion could override disableUpdates.
  const definitelyDisabledByTeam =
    teamPolicy?.disableUpdates === true && teamPolicy.minimumVersion === undefined
  return (
    !definitelyDisabledByTeam &&
    (resolveAutomaticUpdateMode(settings) !== 'off' ||
      teamPolicy?.updateDelayDays !== undefined ||
      teamPolicy?.forceUpdates === true)
  )
}

export const getCheckForUpdatesSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate(
    'auto.components.settings.GeneralUpdateSettingsSection.6d27bd46e3',
    'Check for updates'
  ),
  description: translate(
    'auto.components.settings.GeneralUpdateSettingsSection.ceb579abaf',
    'Check for app updates and install a newer Topo version.'
  ),
  keywords: [
    ...translateSearchKeyword('settings.general.search.keywords.about', 'about'),
    ...translateSearchKeyword('auto.components.settings.general.search.f89a94773c', 'update'),
    ...translateSearchKeyword('auto.components.settings.general.search.9e86ccd05c', 'version'),
    ...translateSearchKeyword(
      'auto.components.settings.general.search.c9d8c1ce66',
      'release notes'
    ),
    ...translateSearchKeyword('auto.components.settings.general.search.e49e739a59', 'download')
  ]
}))

export const getAutomaticUpdatesSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  ...getAutomaticUpdatesSettingCopy(),
  keywords: [
    ...translateSearchKeyword('auto.components.settings.general.search.f89a94773c', 'update'),
    ...translateSearchKeyword('components.settings.workspaceCleanup.search.automatic', 'automatic'),
    ...translateSearchKeyword('components.settings.nativeChat.behaviorTitle', 'Behavior'),
    ...translateSearchKeyword('auto.components.settings.agents.search.60393e1b17', 'disable'),
    ...translateSearchKeyword('settings.automaticUpdates.modeOff', 'Off'),
    ...translateSearchKeyword('components.settings.workspaceCleanup.search.manual', 'manual'),
    ...translateSearchKeyword('settings.automaticUpdates.modeNotify', 'Check'),
    ...translateSearchKeyword('settings.automaticUpdates.modeAuto', 'Install')
  ]
}))

export const getUpdateDelaySearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: getUpdateDelayTitle(),
  description: getUpdateDelayDescription(),
  keywords: [
    ...translateSearchKeyword('auto.components.settings.general.search.f89a94773c', 'update'),
    ...translateSearchKeyword('settings.updateDelay.keywordDelay', 'delay'),
    ...translateSearchKeyword('settings.updateDelay.keywordCooldown', 'cooldown'),
    ...translateSearchKeyword('settings.updateDelay.keywordDefer', 'defer'),
    ...translateSearchKeyword('components.settings.voice.cleanup.consent.waitLabel', 'Wait'),
    ...translateSearchKeyword(
      'auto.components.settings.ReleaseChannelSection.stableLabel',
      'Stable'
    ),
    ...translateSearchKeyword('settings.updateDelay.keywordSecurity', 'security'),
    ...translateSearchKeyword('settings.updateDelay.keywordSupplyChain', 'supply chain')
  ]
}))

export const getRemoteServerUpdatesSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.GeneralRemoteServerUpdates.fdd271abf0',
      'Remote Topo servers'
    ),
    description: translate(
      'auto.components.settings.GeneralRemoteServerUpdates.description',
      'Check and update paired Topo servers from this client.'
    ),
    keywords: [
      ...translateSearchKeyword(
        'auto.components.settings.AccountsPane.accountScopeRemoteServerUnnamed',
        'Remote server'
      ),
      ...translateSearchKeyword('settings.about.servers.updateAll', 'Update all'),
      ...translateSearchKeyword('auto.components.settings.mobile.pane.search.5e8fda4d7f', 'paired'),
      ...translateSearchKeyword('auto.components.settings.general.search.9e86ccd05c', 'version')
    ]
  })
)

export const getReleaseNotesSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  ...getReleaseNotesSettingCopy(),
  keywords: [
    ...translateSearchKeyword('settings.releaseNotes.keywordReleaseNotes', 'release notes'),
    ...translateSearchKeyword('settings.releaseNotes.keywordChangelog', 'changelog')
  ]
}))
