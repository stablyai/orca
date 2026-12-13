import { Lock } from 'lucide-react'
import { useState } from 'react'
import { toast } from 'sonner'
import { appStoreActions } from '@/store/actions'
import {
  getOrcaCloudTeamCapabilities,
  managesUpdates
} from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import {
  agentCliUpdateSettingsForMode,
  effectiveAgentCliUpdateMode,
  agentCliPolicy,
  type AgentCliUpdateMode
} from '../../../../../shared/updater/agent-cli-update-mode'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { useAppStore } from '@/store/index'
import {
  getClaudeSubagentNavigationTitle,
  getClaudeSubagentNavigationDescription
} from './behavior/claude-subagent-navigation-copy'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { translateLocalExecutionHostLabel } from '../../../runtime/hosts/display/execution-host-label'
import { AgentAwakeSetting } from './behavior/AgentAwakeSetting'
import { AgentCacheTimerSection } from './behavior/AgentCacheTimerSection'
import { AgentRuntimeSetting } from './runtime/AgentRuntimeSetting'
import { CodexTerminalServerIsolationSetting } from './runtime/CodexTerminalServerIsolationSetting'
import { CodexHistorySharingSetting } from './behavior/CodexHistorySharingSetting'
import { DeleteAgentHistoryWithWorkspaceSetting } from './behavior/DeleteAgentHistoryWithWorkspaceSetting'
import {
  getAgentGeneratedTabTitlesDescription,
  getAgentGeneratedTabTitlesTitle
} from './behavior/agent-generated-tab-title-copy'
import {
  getClaudeSessionNameSyncDescription,
  getClaudeSessionNameSyncTitle
} from './behavior/claude-session-name-sync-copy'
import {
  getAgentStatusHooksDescription,
  getAgentStatusHooksTitle
} from './behavior/agent-status-hooks-copy'
import {
  getAgentCliUpdateCheckDescription,
  getAgentCliUpdateCheckSearchKeywords,
  getAgentCliUpdateCheckTitle
} from './behavior/agent-cli-update-check-copy'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import { isPairedWebClientWindow } from '@/app-shell/chrome/desktop-window-chrome'
import { AgentLaunchSettingsSection } from './launch/AgentLaunchSettingsSection'
import {
  AgentPermissionsSetting,
  type AgentPermissionsSettingProps
} from './permissions/AgentPermissionsSetting'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import { SettingsGroup } from '../section-layout/SettingsGroup'
import { useTranslate } from '@/i18n/use-translate'
import { AgentWorkspaceTrustSetting } from './behavior/AgentWorkspaceTrustSetting'

type AgentSettingProps = {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void | Promise<void>
}

type AgentsPaneProps = AgentSettingProps & {
  /** Host whose agent launch settings and detected agents the pane shows. */
  hostScope: SettingsHostScope
  /** Settings > Agents only; the New Workspace composer's Agents dialog leaves out this destructive switch. */
  showDeleteAgentHistory?: boolean
  wslSupportedPlatform?: boolean
  wslAvailable?: boolean
  wslDistros?: string[]
  wslCapabilitiesLoading?: boolean
}

export function AgentsPane({
  settings,
  updateSettings,
  hostScope,
  showDeleteAgentHistory = false,
  wslSupportedPlatform,
  wslAvailable,
  wslDistros,
  wslCapabilitiesLoading
}: AgentsPaneProps): React.JSX.Element {
  const t = useTranslate()
  return (
    <div className="space-y-10">
      <AgentLaunchSettingsSection
        settings={settings}
        updateSettings={updateSettings}
        hostScope={hostScope}
        renderPermissions={renderAgentPermissions}
      />
      <SettingsGroup>
        <CodexHistorySharingSetting
          settings={settings}
          updateSettings={updateSettings}
          hostScope={hostScope}
        />
        {showDeleteAgentHistory && !isPairedWebClientWindow() ? (
          <DeleteAgentHistoryWithWorkspaceSetting settings={settings} hostScope={hostScope} />
        ) : null}
      </SettingsGroup>
      <SettingsGroup title={translateLocalExecutionHostLabel()}>
        <AgentRuntimeSetting
          settings={settings}
          updateSettings={updateSettings}
          refresh={() =>
            useAppStore
              .getState()
              .refreshDetectedAgents(undefined, { wakeWslDistro: true, userInitiated: true })
          }
          wslSupportedPlatform={wslSupportedPlatform}
          wslAvailable={wslAvailable}
          wslDistros={wslDistros}
          wslCapabilitiesLoading={wslCapabilitiesLoading}
        />
        <AgentStatusHooksSetting settings={settings} updateSettings={updateSettings} />
        <AgentCliUpdateCheckSetting settings={settings} />
        <SettingsSwitchRow
          label={getClaudeSubagentNavigationTitle(t)}
          description={getClaudeSubagentNavigationDescription(t)}
          checked={settings.claudeSubagentNavigationEnabled !== false}
          onChange={() =>
            updateSettings({
              claudeSubagentNavigationEnabled: settings.claudeSubagentNavigationEnabled === false
            })
          }
          ariaLabel={getClaudeSubagentNavigationTitle(t)}
        />
        {!isPairedWebClientWindow() ? (
          <>
            <AgentWorkspaceTrustSetting settings={settings} updateSettings={updateSettings} />
            <CodexTerminalServerIsolationSetting
              settings={settings}
              updateSettings={updateSettings}
            />
          </>
        ) : null}
        <AgentGeneratedTabTitlesSetting settings={settings} updateSettings={updateSettings} />
        <ClaudeSessionNameSyncSetting settings={settings} updateSettings={updateSettings} />
        {!isPairedWebClientWindow() ? (
          <AgentAwakeSetting settings={settings} updateSettings={updateSettings} />
        ) : null}
      </SettingsGroup>
      <AgentCacheTimerSection settings={settings} updateSettings={updateSettings} />
    </div>
  )
}

function renderAgentPermissions(props: AgentPermissionsSettingProps): React.ReactNode {
  return <AgentPermissionsSetting {...props} />
}

function AgentStatusHooksSetting({ settings, updateSettings }: AgentSettingProps) {
  const t = useTranslate()
  const enabled = settings.agentStatusHooksEnabled !== false
  return (
    <SettingsSwitchRow
      label={getAgentStatusHooksTitle(t)}
      description={getAgentStatusHooksDescription(t)}
      checked={enabled}
      onChange={() => updateSettings({ agentStatusHooksEnabled: !enabled })}
      ariaLabel={getAgentStatusHooksTitle(t)}
    />
  )
}

export function AgentCliUpdateCheckSetting({ settings }: Pick<AgentSettingProps, 'settings'>) {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const paired = isPairedWebClientWindow()
  const policy = useAppStore((s) => agentCliPolicy(s.orcaProfileAuthStatus))
  const veto = useAppStore((s) =>
    managesUpdates(getOrcaCloudTeamCapabilities(s.orcaProfileAuthStatus)?.teamPolicy)
  )
  const locked = policy !== 'member'
  const title = getAgentCliUpdateCheckTitle(t)
  const mode = effectiveAgentCliUpdateMode(settings, policy)
  const description = locked ? (
    <span className="inline-flex items-center gap-1">
      <Lock aria-hidden className="size-3" />
      {policy === 'pending'
        ? t('agentCliUpdate.waiting', 'Waiting for team policy')
        : t('agentCliUpdate.managed', 'Managed by your team')}
    </span>
  ) : veto ? (
    t('agentCliUpdate.policy', 'Your team manages updates')
  ) : mode === 'off' ? (
    t('agentCliUpdate.offHelp', 'Orca won’t check for CLI updates')
  ) : mode === 'auto' && !paired ? (
    getAgentCliUpdateCheckDescription(t)
  ) : (
    t('agentCliUpdate.remindHelp', 'Show a reminder when updates are available')
  )
  const labels = {
    off: t('settings.automaticUpdates.modeOff', 'Off'),
    remind: t('agentCliUpdate.remind', 'Update reminder'),
    auto: t('agentCliUpdate.auto', 'Auto-update')
  }
  const modes: AgentCliUpdateMode[] =
    paired && !locked ? ['off', 'remind'] : ['off', 'remind', 'auto']
  const select = async (next: AgentCliUpdateMode) => {
    if (locked || agentCliPolicy(useAppStore.getState().orcaProfileAuthStatus) !== 'member') {
      return
    }
    setSaving(true)
    try {
      await appStoreActions.updateSettingsOrThrow(
        paired ? { checkAgentCliUpdates: next !== 'off' } : agentCliUpdateSettingsForMode(next)
      )
    } catch {
      toast.error(t('settings.automaticUpdates.saveFailed', 'Could not save automatic updates.'))
    }
    setSaving(false)
  }
  return (
    <SearchableSetting
      title={title}
      description={getAgentCliUpdateCheckDescription(t)}
      keywords={getAgentCliUpdateCheckSearchKeywords()}
    >
      <SettingsRow
        label={title}
        description={description}
        control={
          <SettingsSegmentedControl<AgentCliUpdateMode>
            size="sm"
            wrap
            ariaLabel={title}
            value={paired && !locked && mode === 'auto' ? 'remind' : mode}
            onChange={select}
            options={modes.map((value) => ({
              value,
              label: labels[value],
              disabled: locked || saving || (value === 'auto' && veto)
            }))}
          />
        }
      />
    </SearchableSetting>
  )
}

function AgentGeneratedTabTitlesSetting({ settings, updateSettings }: AgentSettingProps) {
  const t = useTranslate()
  const enabled = settings.tabAutoGenerateTitle === true
  return (
    <SettingsSwitchRow
      label={getAgentGeneratedTabTitlesTitle(t)}
      description={getAgentGeneratedTabTitlesDescription(t)}
      checked={enabled}
      onChange={() => updateSettings({ tabAutoGenerateTitle: !enabled })}
      ariaLabel={getAgentGeneratedTabTitlesTitle(t)}
    />
  )
}

function ClaudeSessionNameSyncSetting({ settings, updateSettings }: AgentSettingProps) {
  const t = useTranslate()
  const enabled = settings.claudeSessionNameSync !== false
  return (
    <SettingsSwitchRow
      label={getClaudeSessionNameSyncTitle(t)}
      description={getClaudeSessionNameSyncDescription(t)}
      checked={enabled}
      onChange={() => updateSettings({ claudeSessionNameSync: !enabled })}
      ariaLabel={getClaudeSessionNameSyncTitle(t)}
    />
  )
}
