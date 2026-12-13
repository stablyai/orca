import { Button } from '@/components/ui/button'
import { useState } from 'react'
import { toast } from 'sonner'
import { appStoreActions } from '@/store/actions'
import {
  getOrcaCloudTeamCapabilities,
  managesUpdates
} from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import {
  agentCliConsent,
  resolveAgentCliUpdateMode,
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
    <div className="space-y-8">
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
      <SettingsGroup>
        <AgentCliUpdateCheckSetting settings={settings} />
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
  const managed = useAppStore((s) =>
    managesUpdates(getOrcaCloudTeamCapabilities(s.orcaProfileAuthStatus)?.teamPolicy)
  )
  const title = getAgentCliUpdateCheckTitle(t)
  const mode = resolveAgentCliUpdateMode(settings)
  const paired = isPairedWebClientWindow()
  const selected = paired && mode === 'auto' ? 'remind' : mode
  const localOnly = mode === 'auto' && settings.agentCliAutoUpdateScope !== 'connected'
  const showNotices = !settings.agentCliAutoUpdateNotifyDismissed
  const notices = t('agentCliUpdate.notices', 'Show auto-update notices')
  const description = managed
    ? t('agentCliUpdate.policy', 'Your team manages updates')
    : mode === 'off'
      ? t('agentCliUpdate.offHelp', 'Orca won’t check for CLI updates')
      : mode === 'auto' && !paired
        ? localOnly
          ? t('agentCliUpdate.localOnly', 'Only on this computer')
          : getAgentCliUpdateCheckDescription(t)
        : t('agentCliUpdate.remindHelp', 'Show a reminder when updates are available')
  const labels = {
    off: t('settings.automaticUpdates.modeOff', 'Off'),
    remind: t('agentCliUpdate.remind', 'Update reminder'),
    auto: t('agentCliUpdate.auto', 'Auto-update')
  }
  const modes: AgentCliUpdateMode[] = paired ? ['off', 'remind'] : ['off', 'remind', 'auto']
  const save = async (changes: Partial<typeof settings>) => {
    setSaving(true)
    try {
      await appStoreActions.updateSettingsOrThrow(changes)
    } catch {
      toast.error(t('settings.automaticUpdates.saveFailed', 'Could not save automatic updates.'))
    }
    setSaving(false)
  }
  const include = () => save({ agentCliAutoUpdateScope: 'connected' })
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
            value={selected}
            onChange={(next) => {
              if (next !== selected) {
                void save(paired ? { checkAgentCliUpdates: next !== 'off' } : agentCliConsent(next))
              }
            }}
            options={modes.map((value) => ({
              value,
              label: labels[value],
              disabled: saving || (value === 'auto' && managed)
            }))}
          />
        }
      />
      {!paired && localOnly && !managed && (
        <Button variant="link" size="inlineText" disabled={saving} onClick={include}>
          {t('agentCliUpdate.include', 'Include connected machines')}
        </Button>
      )}
      {!paired && mode === 'auto' && (
        <SettingsSwitchRow
          label={notices}
          disabled={saving}
          ariaLabel={notices}
          checked={showNotices}
          onChange={() => save({ agentCliAutoUpdateNotifyDismissed: showNotices })}
        />
      )}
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
