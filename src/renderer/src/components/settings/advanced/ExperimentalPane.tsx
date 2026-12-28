import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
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
import { UnifiedSidebarExperimentalSetting } from './UnifiedSidebarExperimentalSetting'
import { SharedCodexServersExperimentalSetting } from './SharedCodexServersExperimentalSetting'
import { HostExperimentalSetting } from './HostExperimentalSetting'
import { MacTerminalHostIdentitySetting } from './MacTerminalHostIdentitySetting'
import { ActivityCenterExperimentalSetting } from '../../activity/settings/ActivityCenterExperimentalSetting'
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  type SettingsHostScope
} from '@/runtime/hosts/selection/settings-host-scope'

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
  const { equalizeWorkspaceSplits, animateWorkspaceSplits } = getExperimentalSearchEntry(t)
  const showPet = matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().pet])
  const showUnifiedSidebar = matchesSettingsSearch(searchQuery, [
    getExperimentalSearchEntry().unifiedSidebar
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

  return (
    <div className="space-y-10">
      <SettingsGroup>
        {showAgentDashboard ? (
          <AgentDashboardExperimentalSetting settings={settings} updateSettings={updateSettings} />
        ) : null}

        {showUnifiedSidebar ? (
          <UnifiedSidebarExperimentalSetting settings={settings} updateSettings={updateSettings} />
        ) : null}

        <SearchableSetting {...equalizeWorkspaceSplits}>
          <SettingsSwitchRow
            label={equalizeWorkspaceSplits.title}
            description={equalizeWorkspaceSplits.description}
            checked={settings.experimentalEqualizeWorkspaceSplits === true}
            onChange={(checked) => updateSettings({ experimentalEqualizeWorkspaceSplits: checked })}
          />
        </SearchableSetting>

        <SearchableSetting {...animateWorkspaceSplits}>
          <SettingsSwitchRow
            label={animateWorkspaceSplits.title}
            description={animateWorkspaceSplits.description}
            checked={settings.experimentalAnimateWorkspaceSplits === true}
            onChange={(checked) => updateSettings({ experimentalAnimateWorkspaceSplits: checked })}
          />
        </SearchableSetting>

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

        <HostExperimentalSetting
          id="experimental-slack-question-cards"
          settingKey="experimentalSlackQuestionCards"
          entry={getExperimentalSearchEntry(t).slackQuestionCards}
          hostScope={hostScope}
          settings={settings}
          updateSettings={updateSettings}
        />

        <HostExperimentalSetting
          id="experimental-shallow-clone-repack"
          settingKey="experimentalShallowCloneRepack"
          entry={getExperimentalSearchEntry(t).shallowCloneRepack}
          hostScope={hostScope}
          settings={settings}
          updateSettings={updateSettings}
        />
      </SettingsGroup>

      {hiddenExperimentalUnlocked ? <HiddenExperimentalGroup /> : null}
    </div>
  )
}
