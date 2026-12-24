import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup, SettingsGroupNestedRows } from '../section-layout/SettingsGroup'
import { matchesSettingsSearch } from '../search/settings-search'
import {
  bunAotRuntimeSettingAvailable,
  getExperimentalSearchEntry,
  macTerminalHostIdentitySettingAvailable,
  sharedCodexServersSettingAvailable,
  type OptInOnlyExperimentVisibility
} from './experimental-search'
import { HiddenExperimentalGroup } from './HiddenExperimentalGroup'
import { NumberField } from '../form-controls/SettingsFormControls'
import { useTranslate } from '@/i18n/use-translate'
import { AgentDashboardExperimentalSetting } from '../../dashboard/settings/AgentDashboardExperimentalSetting'
import { EphemeralVmsExperimentalSetting } from '../virtual-machines/recipes/EphemeralVmsExperimentalSetting'
import { BunAotRuntimeExperimentalSetting } from './BunAotRuntimeExperimentalSetting'
import { MacTerminalHostIdentitySetting } from './MacTerminalHostIdentitySetting'
import { ActivityCenterExperimentalSetting } from '../../activity/settings/ActivityCenterExperimentalSetting'
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  type SettingsHostScope
} from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import {
  MAX_AGENT_HIBERNATION_IDLE_MS,
  MIN_AGENT_HIBERNATION_IDLE_MS,
  getEffectiveAgentHibernationIdleMs
} from '@/lib/agent-session/hibernation/agent-hibernation-planner'

const MS_PER_MINUTE = 60 * 1000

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
  const jiraOAuthEntry = getExperimentalSearchEntry().jiraOAuth
  const showJiraOAuth = matchesSettingsSearch(searchQuery, [jiraOAuthEntry])
  const showPet = matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().pet])
  const showAgentDashboard =
    optInOnlyExperimentRows.agentDashboard &&
    matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().agentDashboard])
  const showAgentHibernation = matchesSettingsSearch(searchQuery, [
    getExperimentalSearchEntry().agentHibernation
  ])
  const showSharedCodexServers =
    sharedCodexServersSettingAvailable() &&
    matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().sharedCodexServers])
  const sharedCodexServersEnabled = settings.experimentalSharedCodexServers === true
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
  const slackQuestionCardsTitle = t(
    'settings.experimental.slackQuestionCards.title',
    'Slack question cards for Bots'
  )
  const slackQuestionCardsDescription = t(
    'settings.experimental.slackQuestionCards.description',
    'Bots ask in Slack with a card when an item needs your answer.'
  )
  const slackQuestionCardsCopy =
    slackQuestionCards.setting.state === 'error' || !hostScope.available
      ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
      : slackQuestionCards.setting.state === 'unsupported' || slackQuestionCards.readOnly
        ? getHostSettingUnsupportedNote(hostLabel, t)
        : slackQuestionCardsDescription
  const slackQuestionCardsEnabled =
    slackQuestionCards.setting.state === 'ready' && slackQuestionCards.setting.value
  const slackQuestionCardsDisabled =
    !hostScope.available ||
    slackQuestionCards.setting.state !== 'ready' ||
    slackQuestionCards.readOnly
  const agentHibernationEnabled = settings.experimentalAgentHibernation === true
  // Use the planner’s clamped millisecond value/default while editing minutes.
  const agentHibernationIdleMinutes = Math.round(
    getEffectiveAgentHibernationIdleMs(settings.agentHibernationIdleMs) / MS_PER_MINUTE
  )

  return (
    <div className="space-y-10">
      <SettingsGroup>
        {showAgentDashboard ? (
          <AgentDashboardExperimentalSetting settings={settings} updateSettings={updateSettings} />
        ) : null}

        {showJiraOAuth ? (
          <SearchableSetting
            keywords={[]}
            title={jiraOAuthEntry.title}
            description={jiraOAuthEntry.description}
            id="experimental-jira-oauth"
            className="py-3"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 space-y-1.5">
                <Label htmlFor="experimental-jira-oauth-switch">{jiraOAuthEntry.title}</Label>
                <p className="text-xs text-muted-foreground">{jiraOAuthEntry.description}</p>
              </div>
              <Switch
                id="experimental-jira-oauth-switch"
                checked={settings.experimentalJiraOAuth}
                onCheckedChange={(checked) => updateSettings({ experimentalJiraOAuth: checked })}
              />
            </div>
          </SearchableSetting>
        ) : null}
        {showPet ? (
          <SearchableSetting
            title={t('auto.components.settings.ExperimentalPane.dd6f0a1d45', 'Pet')}
            description={t(
              'auto.components.settings.ExperimentalPane.0e89a574ae',
              'Floating animated pet in the bottom-right corner.'
            )}
            keywords={getExperimentalSearchEntry().pet.keywords}
            className="space-y-3 py-3"
            id="experimental-pet"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 shrink space-y-1.5">
                <Label>{t('auto.components.settings.ExperimentalPane.dd6f0a1d45', 'Pet')}</Label>
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.ExperimentalPane.ca2219fe5e',
                    'Show a pet in the bottom right. Use the status bar pet menu to change it, upload an image or hide it.'
                  )}
                </p>
              </div>
              <Switch
                aria-label={t('auto.components.settings.ExperimentalPane.dd6f0a1d45', 'Pet')}
                checked={settings.experimentalPet}
                onCheckedChange={(checked) => {
                  updateSettings({ experimentalPet: checked })
                }}
              />
            </div>
          </SearchableSetting>
        ) : null}

        {showAgentHibernation ? (
          <SearchableSetting
            title={t(
              'auto.components.settings.ExperimentalPane.agentHibernation.title',
              'Put idle agents to sleep'
            )}
            description={t(
              'auto.components.settings.ExperimentalPane.agentHibernation.description',
              'Stop idle background agent terminals after a delay. Reopen to resume supported sessions.'
            )}
            keywords={getExperimentalSearchEntry().agentHibernation.keywords}
            className="space-y-3 py-3"
            id="experimental-agent-hibernation"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 shrink space-y-0.5">
                <Label>
                  {t(
                    'auto.components.settings.ExperimentalPane.agentHibernation.title',
                    'Put idle agents to sleep'
                  )}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.ExperimentalPane.agentHibernation.copy',
                    'Stop idle background agent terminals after a delay. Reopen to resume supported sessions. Agents started by Orca keep their launch options. Others may use current defaults. Experimental.'
                  )}
                </p>
              </div>
              <Switch
                checked={agentHibernationEnabled}
                aria-label={t(
                  'auto.components.settings.ExperimentalPane.agentHibernation.toggleLabel',
                  'Toggle agent sleep'
                )}
                onCheckedChange={() =>
                  updateSettings({
                    experimentalAgentHibernation: !agentHibernationEnabled
                  })
                }
              />
            </div>
            {agentHibernationEnabled ? (
              <SettingsGroupNestedRows className="space-y-3">
                <NumberField
                  className="py-0"
                  label={t(
                    'auto.components.settings.ExperimentalPane.agentHibernation.idleMinutesLabel',
                    'Sleep after'
                  )}
                  description={t(
                    'auto.components.settings.ExperimentalPane.agentHibernation.idleMinutesDescription',
                    'Idle time after a background agent finishes.'
                  )}
                  value={agentHibernationIdleMinutes}
                  min={MIN_AGENT_HIBERNATION_IDLE_MS / MS_PER_MINUTE}
                  max={MAX_AGENT_HIBERNATION_IDLE_MS / MS_PER_MINUTE}
                  step={1}
                  suffix={t(
                    'auto.components.settings.ExperimentalPane.agentHibernation.idleMinutesSuffix',
                    'minutes'
                  )}
                  onChange={(minutes) =>
                    updateSettings({
                      agentHibernationIdleMs: minutes * MS_PER_MINUTE
                    })
                  }
                />
              </SettingsGroupNestedRows>
            ) : null}
          </SearchableSetting>
        ) : null}

        {showSharedCodexServers ? (
          <SearchableSetting
            title={t(
              'auto.components.settings.ExperimentalPane.sharedCodexServers.title',
              'Shared Codex servers'
            )}
            description={t(
              'auto.components.settings.ExperimentalPane.sharedCodexServers.description',
              'Run Codex chats with matching settings in one process.'
            )}
            keywords={getExperimentalSearchEntry().sharedCodexServers.keywords}
            className="space-y-3 py-3"
            id="experimental-shared-codex-servers"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 shrink space-y-0.5">
                <Label>
                  {t(
                    'auto.components.settings.ExperimentalPane.sharedCodexServers.title',
                    'Shared Codex servers'
                  )}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.ExperimentalPane.sharedCodexServers.copy',
                    'New local chats start faster and use less memory. If the process crashes, all shared chats reconnect. Remote and WSL chats keep separate processes.'
                  )}
                </p>
              </div>
              <Switch
                checked={sharedCodexServersEnabled}
                aria-label={t(
                  'auto.components.settings.ExperimentalPane.sharedCodexServers.toggleLabel',
                  'Toggle shared Codex servers'
                )}
                onCheckedChange={(checked) =>
                  updateSettings({
                    experimentalSharedCodexServers: checked,
                    experimentalSharedCodexServersUserSet: true
                  })
                }
              />
            </div>
          </SearchableSetting>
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
          <SearchableSetting
            title={slackQuestionCardsTitle}
            description={slackQuestionCardsDescription}
            keywords={getExperimentalSearchEntry().slackQuestionCards.keywords}
            className="space-y-3 py-3"
            id="experimental-slack-question-cards"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 shrink space-y-0.5">
                <Label>{slackQuestionCardsTitle}</Label>
                <p className="text-xs text-muted-foreground">{slackQuestionCardsCopy}</p>
              </div>
              <Switch
                aria-label={slackQuestionCardsTitle}
                checked={slackQuestionCardsEnabled}
                disabled={slackQuestionCardsDisabled}
                onCheckedChange={(checked) => void slackQuestionCards.update(checked)}
              />
            </div>
          </SearchableSetting>
        ) : null}
      </SettingsGroup>

      {hiddenExperimentalUnlocked ? <HiddenExperimentalGroup /> : null}
    </div>
  )
}
