import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { matchesSettingsSearch } from '../search/settings-search'
import {
  bunAotRuntimeSettingAvailable,
  getExperimentalSearchEntry,
  macTerminalHostIdentitySettingAvailable,
  sharedCodexServersSettingAvailable,
  type OptInOnlyExperimentVisibility
} from './experimental-search'
import { HiddenExperimentalGroup } from './HiddenExperimentalGroup'
import { useTranslate } from '@/i18n/use-translate'
import { AgentDashboardExperimentalSetting } from '../../dashboard/settings/AgentDashboardExperimentalSetting'
import { EphemeralVmsExperimentalSetting } from '../virtual-machines/recipes/EphemeralVmsExperimentalSetting'
import { BunAotRuntimeExperimentalSetting } from './BunAotRuntimeExperimentalSetting'
import { AgentHibernationExperimentalSetting } from './AgentHibernationExperimentalSetting'
import { PetExperimentalSetting } from './PetExperimentalSetting'
import { ProjectTreeExperimentalSetting } from './ProjectTreeExperimentalSetting'
import { SharedCodexServersExperimentalSetting } from './SharedCodexServersExperimentalSetting'
import { SlackQuestionCardsExperimentalSetting } from './SlackQuestionCardsExperimentalSetting'
import { MacTerminalHostIdentitySetting } from './MacTerminalHostIdentitySetting'
import { ActivityCenterExperimentalSetting } from '../../activity/settings/ActivityCenterExperimentalSetting'
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  type SettingsHostScope
} from '../host-scope/settings-host-scope'
import {
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

type ExperimentalPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  /** Host picked in Settings; host-owned experimental rows read and write this host. */
  hostScope?: SettingsHostScope
  /** Unlocked by Option-clicking the Experimental title. */
  hiddenExperimentalUnlocked?: boolean
  /** From useOptInOnlyExperimentRows, held by the Settings page for the whole visit. */
  optInOnlyExperimentRows: OptInOnlyExperimentVisibility
}

export function ExperimentalPane({
  settings,
  updateSettings,
  hostScope = LOCAL_SETTINGS_HOST_SCOPE,
  hiddenExperimentalUnlocked = false,
  optInOnlyExperimentRows
}: ExperimentalPaneProps): React.JSX.Element {
  const t = useTranslate()
  const searchQuery = useAppStoreKey('settingsSearchQuery')
  const showPet = matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().pet])
  const showProjectTree = matchesSettingsSearch(searchQuery, [
    getExperimentalSearchEntry().projectTree
  ])
  const showAgentDashboard =
    optInOnlyExperimentRows.agentDashboard &&
    matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().agentDashboard])
  const showAgentHibernation = matchesSettingsSearch(searchQuery, [
    getExperimentalSearchEntry().agentHibernation
  ])
  const showSharedCodexServers =
    sharedCodexServersSettingAvailable() &&
    matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().sharedCodexServers])
  const showActivityCenter = matchesSettingsSearch(searchQuery, [
    getExperimentalSearchEntry().activityCenter
  ])
  const showMacTerminalHostIdentity =
    macTerminalHostIdentitySettingAvailable() &&
    matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().macTerminalHostIdentity])
  const showSlackQuestionCards = matchesSettingsSearch(searchQuery, [
    getExperimentalSearchEntry().slackQuestionCards
  ])
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const slackQuestionCards = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'experimentalSlackQuestionCards',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })

  return (
    <div className="space-y-10">
      <SettingsGroup>
        {showAgentDashboard ? (
          <AgentDashboardExperimentalSetting settings={settings} updateSettings={updateSettings} />
        ) : null}

        {showProjectTree ? (
          <ProjectTreeExperimentalSetting settings={settings} updateSettings={updateSettings} />
        ) : null}

        {showPet ? (
          <PetExperimentalSetting settings={settings} updateSettings={updateSettings} />
        ) : null}

        {showAgentHibernation ? (
          <AgentHibernationExperimentalSetting
            settings={settings}
            updateSettings={updateSettings}
          />
        ) : null}

        {showSharedCodexServers ? (
          <SharedCodexServersExperimentalSetting
            settings={settings}
            updateSettings={updateSettings}
          />
        ) : null}

        {showActivityCenter ? (
          <ActivityCenterExperimentalSetting settings={settings} updateSettings={updateSettings} />
        ) : null}

        <EphemeralVmsExperimentalSetting settings={settings} updateSettings={updateSettings} />

        {bunAotRuntimeSettingAvailable() ? (
          <BunAotRuntimeExperimentalSetting settings={settings} updateSettings={updateSettings} />
        ) : null}

        {showMacTerminalHostIdentity ? (
          <MacTerminalHostIdentitySetting settings={settings} updateSettings={updateSettings} />
        ) : null}

        {showSlackQuestionCards ? (
          <SlackQuestionCardsExperimentalSetting
            hostSetting={slackQuestionCards}
            hostLabel={hostLabel}
            hostAvailable={hostScope.available}
          />
        ) : null}
      </SettingsGroup>

      {hiddenExperimentalUnlocked ? <HiddenExperimentalGroup /> : null}
    </div>
  )
}
