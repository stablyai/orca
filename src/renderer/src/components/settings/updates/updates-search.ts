import { translate } from '@/i18n/i18n'
import { createLocalizedCatalog } from '@/i18n/localized-catalog'
import {
  teamDisablesUpdatesFor,
  type OrcaCloudTeamPolicy
} from '#shared/orca-profiles/orca-cloud-team-policy'
import { resolveAutomaticUpdateMode } from '#shared/updater/automatic-update-mode'
import type { SettingsSearchEntry } from '../search/settings-search'
import { searchKeywords } from '../search/settings-search-keywords'
import {
  getAutomaticUpdatesSettingCopy,
  getAutoRestartAfterUpdateSettingCopy
} from './automatic-updates-copy'
import { getUpdateDelayDescription, getUpdateDelayTitle } from './update-delay-copy'

export function isUpdateDelaySettingVisible(
  settings: Parameters<typeof resolveAutomaticUpdateMode>[0],
  teamPolicy:
    | Pick<
        OrcaCloudTeamPolicy,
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

export function isAutoRestartAfterUpdateSettingVisible(
  settings: Parameters<typeof resolveAutomaticUpdateMode>[0],
  teamPolicy:
    | Pick<OrcaCloudTeamPolicy, 'disableUpdates' | 'minimumVersion' | 'forceUpdates'>
    | undefined,
  appVersion: string | null = null
): boolean {
  const disabledByTeam =
    appVersion !== null
      ? teamDisablesUpdatesFor(teamPolicy, appVersion)
      : teamPolicy?.disableUpdates === true && teamPolicy.minimumVersion === undefined
  return (
    !disabledByTeam &&
    teamPolicy?.forceUpdates !== true &&
    resolveAutomaticUpdateMode(settings) === 'auto'
  )
}

export const getCheckForUpdatesSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: translate(
    'auto.components.settings.GeneralUpdateSettingsSection.6d27bd46e3',
    'Check for updates'
  ),
  description: translate(
    'auto.components.settings.GeneralUpdateSettingsSection.ceb579abaf',
    'Check for app updates and install a newer Orca version.'
  ),
  keywords: searchKeywords([
    ['settings.general.search.keywords.about', 'about'],
    ['auto.components.settings.general.search.f89a94773c', 'update'],
    ['auto.components.settings.general.search.9e86ccd05c', 'version'],
    ['auto.components.settings.general.search.c9d8c1ce66', 'release notes'],
    ['auto.components.settings.general.search.e49e739a59', 'download']
  ])
}))

export const getAutomaticUpdatesSearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  ...getAutomaticUpdatesSettingCopy(),
  keywords: searchKeywords([
    ['auto.components.settings.general.search.f89a94773c', 'update'],
    ['components.settings.workspaceCleanup.search.automatic', 'automatic'],
    ['components.settings.nativeChat.behaviorTitle', 'Behavior'],
    ['auto.components.settings.agents.search.60393e1b17', 'disable'],
    ['settings.automaticUpdates.modeOff', 'Off'],
    ['components.settings.workspaceCleanup.search.manual', 'manual'],
    ['settings.automaticUpdates.modeNotify', 'Check'],
    ['settings.automaticUpdates.modeAuto', 'Install']
  ])
}))

export const getAutoRestartAfterUpdateSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    ...getAutoRestartAfterUpdateSettingCopy(),
    keywords: searchKeywords([
      ['auto.components.settings.general.search.f89a94773c', 'update'],
      ['components.settings.workspaceCleanup.search.automatic', 'automatic'],
      ['settings.automaticUpdates.keywordRestart', 'restart'],
      ['settings.automaticUpdates.keywordIdle', 'idle'],
      ['settings.automaticUpdates.keywordUnattended', 'unattended']
    ])
  })
)

/** The server row's own terms, so a match never opens the Updates card without that row. */
export function getServerAutomaticUpdatesSearchEntry(host: string): SettingsSearchEntry {
  return {
    title: translate('settings.automaticUpdates.serverTitle', 'Update {{host}} automatically', {
      host
    }),
    description: translate(
      'settings.automaticUpdates.serverDescription',
      'Orca installs new versions there and restarts only when nothing is running on it.'
    ),
    keywords: getAutomaticUpdatesSearchEntry().keywords
  }
}

export const getUpdateDelaySearchEntry = createLocalizedCatalog((): SettingsSearchEntry => ({
  title: getUpdateDelayTitle(),
  description: getUpdateDelayDescription(),
  keywords: searchKeywords([
    ['auto.components.settings.general.search.f89a94773c', 'update'],
    ['settings.updateDelay.keywordDelay', 'delay'],
    ['settings.updateDelay.keywordCooldown', 'cooldown'],
    ['settings.updateDelay.keywordDefer', 'defer'],
    ['components.settings.voice.cleanup.consent.waitLabel', 'Wait'],
    ['auto.components.settings.ReleaseChannelSection.stableLabel', 'Stable'],
    ['settings.updateDelay.keywordSecurity', 'security'],
    ['settings.updateDelay.keywordSupplyChain', 'supply chain']
  ])
}))

export const getRemoteServerUpdatesSearchEntry = createLocalizedCatalog(
  (): SettingsSearchEntry => ({
    title: translate(
      'auto.components.settings.GeneralRemoteServerUpdates.fdd271abf0',
      'Remote Orca servers'
    ),
    description: translate(
      'auto.components.settings.GeneralRemoteServerUpdates.description',
      'Check and update paired Orca servers from this client.'
    ),
    keywords: searchKeywords([
      ['auto.components.settings.AccountsPane.accountScopeRemoteServerUnnamed', 'Remote server'],
      ['settings.about.action.checkForUpdates', 'Check for updates'],
      ['settings.about.servers.updateAll', 'Update all'],
      ['auto.components.settings.mobile.pane.search.5e8fda4d7f', 'paired'],
      ['auto.components.settings.general.search.9e86ccd05c', 'version']
    ])
  })
)
