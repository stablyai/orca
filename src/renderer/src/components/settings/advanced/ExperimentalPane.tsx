import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { Label } from '../../ui/label'
import { Switch } from '../../ui/switch'
import { useAppStore } from '../../../store/index'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { matchesSettingsSearch } from '../search/settings-search'
import {
  getExperimentalSearchEntry,
  sharedCodexServersSettingAvailable,
  type OptInOnlyExperimentVisibility
} from './experimental-search'
import { HiddenExperimentalGroup } from './HiddenExperimentalGroup'
import {
  NumberField,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  type SettingsHostScope
} from '../host-scope/settings-host-scope'
import {
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { useTranslate } from '@/i18n/use-translate'
import { AgentDashboardExperimentalSetting } from '../../dashboard/settings/AgentDashboardExperimentalSetting'
import { EphemeralVmsExperimentalSetting } from '../virtual-machines/recipes/EphemeralVmsExperimentalSetting'
import { AppRailExperimentalSetting } from '../../app-rail/AppRailExperimentalSetting'
import { ActivityCenterExperimentalSetting } from '../../activity/settings/ActivityCenterExperimentalSetting'
import { WslHostsExperimentalSetting } from '../wsl/hosts/WslHostsExperimentalSetting'
import { wslHostsAvailable } from '../../../runtime/hosts/wsl/use-wsl-hosts-enabled'
import {
  MAX_AGENT_HIBERNATION_IDLE_MS,
  MIN_AGENT_HIBERNATION_IDLE_MS,
  getEffectiveAgentHibernationIdleMs
} from '@/lib/agent-session/hibernation/agent-hibernation-planner'
import { trackWorktreeCardStyleChanged } from '@/components/sidebar/workspace-card/template/worktree-card-style-telemetry'
import {
  isWorktreeCardStyleInSettings,
  selectSavedWorktreeCardStyle,
  worktreeCardStyleSettingsPatch,
  type WorktreeCardStyle
} from '@/store/appearance/worktree-card-style'

const MS_PER_MINUTE = 60 * 1000

type ExperimentalPaneProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
  hostScope?: SettingsHostScope
  updateSettingsOrThrow?: ExperimentalPaneProps['updateSettings']
  /** Unlocked by Option-clicking the Experimental title. */
  hiddenExperimentalUnlocked?: boolean
  /** From useOptInOnlyExperimentRows, held by the Settings page for the whole visit. */
  optInOnlyExperimentRows: OptInOnlyExperimentVisibility
}

export function ExperimentalPane({
  settings,
  updateSettings,
  hostScope = LOCAL_SETTINGS_HOST_SCOPE,
  updateSettingsOrThrow = updateSettings,
  hiddenExperimentalUnlocked = false,
  optInOnlyExperimentRows
}: ExperimentalPaneProps): React.JSX.Element {
  const t = useTranslate()
  const searchQuery = useAppStore((s) => s.settingsSearchQuery)
  const accountSwitchingEntry = getExperimentalSearchEntry().accountSwitching
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const accountSwitching = useHostSetting({
    owner: hostScope.target,
    settingKey: 'experimentalAccountSwitching',
    localSettings: settings,
    updateLocalSettings: updateSettingsOrThrow,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const showPet = matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().pet])
  const showAgentDashboard =
    optInOnlyExperimentRows.agentDashboard &&
    matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().agentDashboard])
  const showTerminalAttention =
    optInOnlyExperimentRows.terminalAttention &&
    matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().terminalAttention])
  const showAgentHibernation = matchesSettingsSearch(searchQuery, [
    getExperimentalSearchEntry().agentHibernation
  ])
  const showSharedCodexServers =
    sharedCodexServersSettingAvailable() &&
    matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().sharedCodexServers])
  const sharedCodexServersEnabled = settings.experimentalSharedCodexServers === true
  const showNewWorktreeCardStyle =
    isWorktreeCardStyleInSettings(settings) &&
    matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().newWorktreeCardStyle])
  const savedCardStyle = selectSavedWorktreeCardStyle(settings)
  const showAppRail = matchesSettingsSearch(searchQuery, [getExperimentalSearchEntry().appRail])
  const showActivityCenter = matchesSettingsSearch(searchQuery, [
    getExperimentalSearchEntry().activityCenter
  ])
  const agentHibernationEnabled = settings.experimentalAgentHibernation === true
  // Use the planner’s clamped millisecond value/default while editing minutes.
  const agentHibernationIdleMinutes = Math.round(
    getEffectiveAgentHibernationIdleMs(settings.agentHibernationIdleMs) / MS_PER_MINUTE
  )

  return (
    <div className="space-y-8">
      <SettingsGroup>
        {matchesSettingsSearch(searchQuery, [accountSwitchingEntry]) ? (
          <SearchableSetting {...accountSwitchingEntry} className="py-3">
            <SettingsSwitchRow
              label={accountSwitchingEntry.title}
              description={accountSwitchingEntry.description}
              checked={accountSwitching.setting.state === 'ready' && accountSwitching.setting.value}
              disabled={!hostScope.available || accountSwitching.setting.state !== 'ready'}
              onChange={() => {
                if (accountSwitching.setting.state === 'ready') {
                  void accountSwitching.update(!accountSwitching.setting.value)
                }
              }}
            />
          </SearchableSetting>
        ) : null}
        {showAgentDashboard ? (
          <AgentDashboardExperimentalSetting settings={settings} updateSettings={updateSettings} />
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
                    'Shows a small animated pet pinned to the bottom-right corner. Pick a character (Claudino, OpenCode, Gremlin) or upload your own PNG, APNG, GIF, WebP, JPG, or SVG from the status-bar pet menu. Hide it any time from the same menu without disabling this setting.'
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

        {showTerminalAttention ? (
          <SearchableSetting
            title={t('auto.components.settings.ExperimentalPane.ec897e8d89', 'Terminal attention')}
            description={t(
              'auto.components.settings.ExperimentalPane.88b7613afb',
              'Persistent pane highlight for terminal bell and agent-completion events.'
            )}
            keywords={getExperimentalSearchEntry().terminalAttention.keywords}
            className="space-y-3 py-3"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 shrink space-y-0.5">
                <Label>
                  {t('auto.components.settings.ExperimentalPane.ec897e8d89', 'Terminal attention')}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.ExperimentalPane.a20d5ea365',
                    'Keeps a pane-level highlight visible after terminal bell or agent-completion events until you interact with that pane. Experimental while we tune the signal.'
                  )}
                </p>
              </div>
              <Switch
                aria-label={t(
                  'auto.components.settings.ExperimentalPane.ec897e8d89',
                  'Terminal attention'
                )}
                checked={settings.experimentalTerminalAttention}
                onCheckedChange={(checked) =>
                  updateSettings({
                    experimentalTerminalAttention: checked
                  })
                }
              />
            </div>
          </SearchableSetting>
        ) : null}

        {showAgentHibernation ? (
          <SearchableSetting
            title={t(
              'auto.components.settings.ExperimentalPane.agentHibernation.title',
              'Agent sleep'
            )}
            description={t(
              'auto.components.settings.ExperimentalPane.agentHibernation.description',
              'Stops idle background agent terminals after the configured idle window and resumes supported sessions when you open them again.'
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
                    'Agent sleep'
                  )}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.ExperimentalPane.agentHibernation.copy',
                    'Stops idle background agent terminals after the configured idle window and resumes supported sessions when you open them again. Agent sleep preserves launch options for agents started by Orca. Manually started agents may resume with your current Orca defaults. Experimental while we tune the safety model.'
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
              <div className="ml-4 space-y-3 border-l border-border pl-4">
                <NumberField
                  className="py-0"
                  label={t(
                    'auto.components.settings.ExperimentalPane.agentHibernation.idleMinutesLabel',
                    'Sleep after'
                  )}
                  description={t(
                    'auto.components.settings.ExperimentalPane.agentHibernation.idleMinutesDescription',
                    'How many idle minutes a completed background agent must wait before Orca can sleep it.'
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
              </div>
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
              'Codex chats with the same setup share one background process instead of starting one per chat.'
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
                    'Uses less memory and starts new chats faster. If a shared process crashes, all of its chats reconnect. Applies to chats on this computer started after you change it; remote and WSL hosts keep one process per chat.'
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

        {showNewWorktreeCardStyle ? (
          <SearchableSetting
            title={t(
              'auto.components.settings.ExperimentalPane.worktreeCardStyle.title',
              'Card style'
            )}
            description={t(
              'auto.components.settings.ExperimentalPane.worktreeCardStyle.copy',
              'Choose how workspace cards look in the sidebar.'
            )}
            keywords={getExperimentalSearchEntry().newWorktreeCardStyle.keywords}
            className="space-y-3 py-3"
            id="experimental-new-worktree-card-style"
          >
            <div className="flex items-start justify-between gap-4">
              <div className="min-w-0 shrink space-y-0.5">
                <Label>
                  {t(
                    'auto.components.settings.ExperimentalPane.worktreeCardStyle.title',
                    'Card style'
                  )}
                </Label>
                <p className="text-xs text-muted-foreground">
                  {t(
                    'auto.components.settings.ExperimentalPane.worktreeCardStyle.copy',
                    'Choose how workspace cards look in the sidebar.'
                  )}
                </p>
              </div>
              <SettingsSegmentedControl<WorktreeCardStyle>
                size="sm"
                value={savedCardStyle}
                onChange={(style) => {
                  void Promise.resolve(updateSettings(worktreeCardStyleSettingsPatch(style))).then(
                    () => {
                      const state = useAppStore.getState()
                      if (selectSavedWorktreeCardStyle(state.settings) !== style) {
                        return
                      }
                      state.setWorktreeCardsIntroChoice(null)
                      if (style !== savedCardStyle) {
                        trackWorktreeCardStyleChanged(style, 'settings')
                      }
                    }
                  )
                }}
                ariaLabel={t(
                  'auto.components.settings.ExperimentalPane.worktreeCardStyle.ariaLabel',
                  'Card style'
                )}
                options={[
                  {
                    value: 'classic',
                    label: t(
                      'auto.components.settings.ExperimentalPane.worktreeCardStyle.classic',
                      'Classic'
                    )
                  },
                  {
                    value: 'v1',
                    label: t(
                      'auto.components.settings.ExperimentalPane.worktreeCardStyle.experimentalV1',
                      'Experimental v1'
                    )
                  },
                  {
                    value: 'v2',
                    label: t(
                      'auto.components.settings.ExperimentalPane.worktreeCardStyle.experimentalV2',
                      'Experimental v2'
                    )
                  }
                ]}
              />
            </div>
          </SearchableSetting>
        ) : null}

        {showAppRail ? (
          <AppRailExperimentalSetting settings={settings} updateSettings={updateSettings} />
        ) : null}

        {showActivityCenter ? (
          <ActivityCenterExperimentalSetting settings={settings} updateSettings={updateSettings} />
        ) : null}

        <EphemeralVmsExperimentalSetting settings={settings} updateSettings={updateSettings} />

        {wslHostsAvailable() ? (
          <WslHostsExperimentalSetting settings={settings} updateSettings={updateSettings} />
        ) : null}
      </SettingsGroup>

      {hiddenExperimentalUnlocked ? <HiddenExperimentalGroup /> : null}
    </div>
  )
}
