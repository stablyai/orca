import { useConsentFleet } from './agent-cli-consent-fleet'
import { BulkCliConsent } from './BulkCliConsent'
import { CircleHelp, Info, Lock } from 'lucide-react'
import { useEffect, useState } from 'react'
import { toast } from 'sonner'
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip'
import { callRuntimeRpc } from '@/runtime/rpc/calls/runtime-rpc-call'
import { appStoreActions } from '@/store/actions'
import {
  getOrcaCloudTeamCapabilities,
  managesUpdates
} from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import {
  effectiveAgentCliUpdateMode,
  agentCliPolicy,
  type AgentCliUpdateMode
} from '../../../../../shared/updater/agent-cli-update-mode'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import { useAppStore } from '@/store/index'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import {
  getClaudeSubagentNavigationTitle,
  getClaudeSubagentNavigationDescription,
  getClaudeSubagentNavigationHelpLabel,
  getClaudeSubagentNavigationHelpTooltip,
  getClaudeSubagentNavigationPolicyTitle,
  getClaudeSubagentNavigationPolicyBody
} from './behavior/claude-subagent-navigation-copy'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { translateLocalExecutionHostLabel } from '../../../runtime/hosts/display/execution-host-label'
import { AgentAwakeSetting } from './behavior/AgentAwakeSetting'
import { KeepScreenOnSetting } from './behavior/KeepScreenOnSetting'
import { AgentCacheTimerSection } from './behavior/AgentCacheTimerSection'
import { AgentRuntimeSetting } from './runtime/AgentRuntimeSetting'
import { CodexTerminalServerIsolationSetting } from './runtime/CodexTerminalServerIsolationSetting'
import { CodexHistorySharingSetting } from './behavior/CodexHistorySharingSetting'
import { DeleteAgentHistoryWithWorkspaceSetting } from './behavior/DeleteAgentHistoryWithWorkspaceSetting'
import {
  getAgentGeneratedTabTitlesDescription,
  getAgentGeneratedTabTitlesTitle
} from './behavior/agent-generated-tab-title-copy'
import { AgentStatusHooksSetting } from './behavior/AgentStatusHooksSetting'
import { useAgentHostSwitch } from './behavior/use-agent-host-switch'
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
import {
  LOCAL_SETTINGS_HOST_SCOPE,
  type SettingsHostScope
} from '../host-scope/settings-host-scope'
import { usePickedSettingsHostName } from '../host-scope/setting-scope-label'
import { AGENT_TAB_NAMES_ROW_ID } from './agents-search'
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
  // Null without a picker (a web page, the composer's dialog), where this computer's rows stay.
  const otherComputerPicked = usePickedSettingsHostName() !== null
  const showThisComputerDesktopRows = !otherComputerPicked && !isPairedWebClientWindow()
  const hookScope = otherComputerPicked ? hostScope : LOCAL_SETTINGS_HOST_SCOPE
  return (
    <div className="space-y-10">
      <AgentLaunchSettingsSection
        settings={settings}
        updateSettings={updateSettings}
        hostScope={hostScope}
        renderPermissions={renderAgentPermissions}
      />
      <SettingsGroup>
        <SearchableSetting
          className="@container"
          title={getAgentCliUpdateCheckTitle(t)}
          description={getAgentCliUpdateCheckDescription(t)}
          keywords={getAgentCliUpdateCheckSearchKeywords()}
        >
          {isPairedWebClientWindow() ? (
            <AgentCliUpdateCheckSetting settings={settings} />
          ) : (
            <MachineUpdates settings={settings} hostScope={hostScope} />
          )}
        </SearchableSetting>
      </SettingsGroup>
      <SettingsGroup>
        <CodexHistorySharingSetting
          settings={settings}
          updateSettings={updateSettings}
          hostScope={hostScope}
        />
        {!isPairedWebClientWindow() ? (
          <CodexTerminalServerIsolationSetting
            settings={settings}
            updateSettings={updateSettings}
            hostScope={hostScope}
          />
        ) : null}
        {showDeleteAgentHistory && !isPairedWebClientWindow() ? (
          <DeleteAgentHistoryWithWorkspaceSetting settings={settings} hostScope={hostScope} />
        ) : null}
      </SettingsGroup>
      <SettingsGroup title={otherComputerPicked ? undefined : translateLocalExecutionHostLabel()}>
        {otherComputerPicked ? null : (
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
        )}
        <AgentStatusHooksSetting
          settings={settings}
          updateSettings={updateSettings}
          hostScope={hookScope}
        />
        <ClaudeSubagentNavigationSetting
          settings={settings}
          updateSettings={updateSettings}
          hostScope={hookScope}
        />
        {showThisComputerDesktopRows ? (
          <AgentWorkspaceTrustSetting settings={settings} updateSettings={updateSettings} />
        ) : null}
        {otherComputerPicked ? null : (
          <AgentGeneratedTabTitlesSetting settings={settings} updateSettings={updateSettings} />
        )}
        {showThisComputerDesktopRows ? (
          <>
            <AgentAwakeSetting settings={settings} updateSettings={updateSettings} />
            <KeepScreenOnSetting settings={settings} updateSettings={updateSettings} />
          </>
        ) : null}
      </SettingsGroup>
      {otherComputerPicked ? null : (
        <AgentCacheTimerSection settings={settings} updateSettings={updateSettings} />
      )}
    </div>
  )
}

function renderAgentPermissions(props: AgentPermissionsSettingProps): React.ReactNode {
  return <AgentPermissionsSetting {...props} />
}

export function ClaudeSubagentNavigationSetting({
  settings,
  updateSettings,
  hostScope
}: AgentSettingProps & { hostScope: SettingsHostScope }): React.JSX.Element {
  const t = useTranslate()
  const [policyBlocked, setPolicyBlocked] = useState(false)
  const targetKind = hostScope.target.kind
  const targetEnvironmentId =
    hostScope.target.kind === 'environment' ? hostScope.target.environmentId : undefined
  const hostAvailable = hostScope.available
  const configuredClaudeDir = settings.agentDefaultEnv?.claude?.CLAUDE_CONFIG_DIR

  useEffect(() => {
    setPolicyBlocked(false)
    if (!hostAvailable) {
      return
    }
    const target =
      targetKind === 'environment' && targetEnvironmentId
        ? ({ kind: 'environment', environmentId: targetEnvironmentId } as const)
        : ({ kind: 'local' } as const)
    let active = true
    void callRuntimeRpc<{ blocked: boolean }>(target, 'agentHooks.getClaudeSideloadPolicy', null)
      .then((result) => {
        if (active) {
          setPolicyBlocked(result.blocked === true)
        }
      })
      .catch(() => {
        if (active) {
          setPolicyBlocked(false)
        }
      })
    return () => {
      active = false
    }
  }, [targetKind, targetEnvironmentId, hostAvailable, configuredClaudeDir])

  const hostSwitch = useAgentHostSwitch({
    settingKey: 'claudeSubagentNavigationEnabled',
    settings,
    updateSettings,
    hostScope,
    description: getClaudeSubagentNavigationDescription(t)
  })
  const title = getClaudeSubagentNavigationTitle(t)
  return (
    <SettingsSwitchRow
      label={title}
      {...hostSwitch}
      labelAccessory={
        <Tooltip>
          <TooltipTrigger asChild>
            <button
              type="button"
              aria-label={getClaudeSubagentNavigationHelpLabel(t)}
              className="grid size-4 place-items-center rounded text-muted-foreground outline-none transition-colors hover:bg-muted hover:text-foreground focus-visible:ring-[3px] focus-visible:ring-ring/50"
            >
              <CircleHelp className="size-3" />
            </button>
          </TooltipTrigger>
          <TooltipContent side="top" sideOffset={6} className="max-w-xs">
            {getClaudeSubagentNavigationHelpTooltip(t)}
          </TooltipContent>
        </Tooltip>
      }
      note={
        policyBlocked ? (
          <div
            role="note"
            className="mt-2.5 flex w-fit max-w-full items-start gap-2 rounded-md border border-border/70 bg-muted/35 px-3 py-2 text-xs text-muted-foreground"
          >
            <Info aria-hidden className="mt-0.5 size-3.5 shrink-0" />
            <span>
              <strong className="font-medium text-foreground">
                {getClaudeSubagentNavigationPolicyTitle(t)}
              </strong>{' '}
              {getClaudeSubagentNavigationPolicyBody(t)}
            </span>
          </div>
        ) : null
      }
      ariaLabel={title}
    />
  )
}

export function MachineUpdates({
  settings,
  hostScope
}: Pick<AgentsPaneProps, 'settings' | 'hostScope'>) {
  const fleet = useConsentFleet(hostScope)
  return <AgentCliUpdateCheckSetting settings={settings} fleet={fleet} />
}

export function AgentCliUpdateCheckSetting({
  settings,
  fleet
}: Pick<AgentSettingProps, 'settings'> & { fleet?: ReturnType<typeof useConsentFleet> }) {
  const t = useTranslate()
  const [saving, setSaving] = useState(false)
  const paired = !fleet
  const host = fleet?.current
  const consent = host?.skip ? undefined : host?.consent
  const webPolicy = useAppStoreKey('orcaProfileAuthStatus', (orcaProfileAuthStatus) =>
    agentCliPolicy(orcaProfileAuthStatus)
  )
  const webVeto = useAppStoreKey('orcaProfileAuthStatus', (orcaProfileAuthStatus) =>
    managesUpdates(getOrcaCloudTeamCapabilities(orcaProfileAuthStatus)?.teamPolicy)
  )
  const policy = fleet ? (consent?.policy ?? 'member') : webPolicy
  const veto = fleet ? consent?.canAuto === false : webVeto
  const locked = policy !== 'member'
  const title = getAgentCliUpdateCheckTitle(t)
  const mode = fleet
    ? (consent?.effective ?? 'remind')
    : effectiveAgentCliUpdateMode(settings, policy)
  const unavailable =
    fleet && !consent
      ? !host || host.skip === 'offline'
        ? t('agentCliUpdate.offline', 'Offline')
        : host.skip === 'older'
          ? t('agentCliUpdate.older', 'Update server to change')
          : consent === null
            ? fleet.multiple && t('agentCliUpdate.unconfirmed', 'Unconfirmed')
            : t('agentCliUpdate.loading', 'Loading…')
      : null
  const description = locked ? (
    <span className="inline-flex items-center gap-1">
      <Lock aria-hidden className="size-3" />
      {policy === 'pending'
        ? t('agentCliUpdate.waiting', 'Waiting for team policy')
        : t('agentCliUpdate.managed', 'Managed by your team')}
    </span>
  ) : veto ? (
    host ? (
      t('agentCliUpdate.veto', 'Auto-update unavailable on {{host}}', { host: host.name })
    ) : (
      t('agentCliUpdate.policy', 'Your team manages updates')
    )
  ) : mode === 'off' ? (
    t('agentCliUpdate.offHelp', 'Orca won’t check for CLI updates')
  ) : mode === 'auto' && !paired ? (
    t('agentCliUpdate.automaticHelp', 'Update supported CLIs between sessions')
  ) : (
    t('agentCliUpdate.remindHelp', 'Show update reminders')
  )
  const labels = {
    off: t('settings.automaticUpdates.modeOff', 'Off'),
    remind: t('agentCliUpdate.remind', 'Update reminder'),
    auto: t('agentCliUpdate.auto', 'Auto-update')
  }
  const modes: AgentCliUpdateMode[] =
    paired && !locked ? ['off', 'remind'] : ['off', 'remind', 'auto']
  const select = async (next: AgentCliUpdateMode) => {
    if (fleet) {
      if (host && consent) {
        fleet.save(next, [host])
      }
      return
    }
    if (locked || agentCliPolicy(useAppStore.getState().orcaProfileAuthStatus) !== 'member') {
      return
    }
    setSaving(true)
    try {
      await appStoreActions.updateSettingsOrThrow({ checkAgentCliUpdates: next !== 'off' })
    } catch {
      toast.error(t('settings.automaticUpdates.saveFailed', 'Could not save automatic updates.'))
    }
    setSaving(false)
  }
  return (
    <>
      <SettingsRow
        className="@max-sm:[&>div:last-child]:w-full @max-sm:[&_[role=radiogroup]]:w-full @max-sm:[&_[role=radio]]:w-full"
        label={title}
        description={unavailable ?? description}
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
              disabled:
                locked ||
                saving ||
                (!!fleet && (!consent || fleet.saving)) ||
                (value === 'auto' && veto)
            }))}
          />
        }
      />
      {fleet && <BulkCliConsent fleet={fleet} labels={labels} />}
    </>
  )
}

function AgentGeneratedTabTitlesSetting({ settings, updateSettings }: AgentSettingProps) {
  const t = useTranslate()
  const enabled = settings.tabAutoGenerateTitle === true
  return (
    <SettingsSwitchRow
      id={AGENT_TAB_NAMES_ROW_ID}
      label={getAgentGeneratedTabTitlesTitle(t)}
      description={getAgentGeneratedTabTitlesDescription(t)}
      checked={enabled}
      onChange={() => updateSettings({ tabAutoGenerateTitle: !enabled })}
      ariaLabel={getAgentGeneratedTabTitlesTitle(t)}
    />
  )
}
