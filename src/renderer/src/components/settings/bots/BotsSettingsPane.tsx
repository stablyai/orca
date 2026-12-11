import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { useTranslate } from '@/i18n/use-translate'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { translateLocalExecutionHostLabel } from '@/runtime/hosts/display/execution-host-label'
import { useTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import { SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'
import { matchesSettingsSearch } from '../search/settings-search'
import { SettingsGroupHeader } from '../section-layout/SettingsGroup'
import { WorkspaceCleanupSettingsPane } from '../workspace-cleanup/WorkspaceCleanupSettingsPane'
import { getWorkspaceCleanupSettingsSearchParts } from '../workspace-cleanup/workspace-cleanup-settings-search'
import { useBotSettingsAccounts, useBotSettingsComputers } from './bot-settings-computers'
import { BotAccountGroup, BotComputerGroup } from './BotSettingsGroups'

/** The bots switch and this computer's bot settings, then each Orca account and each computer with bots. */
export function BotsSettingsPane({
  settings,
  updateSettings,
  updateHostSettings,
  hostScope
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  updateHostSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  hostScope: SettingsHostScope
}): React.JSX.Element {
  const t = useTranslate()
  const computers = useBotSettingsComputers()
  const accounts = useBotSettingsAccounts(computers)
  const blocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.bots)
  const enabled = !blocked && settings.botsEnabled !== false
  const sharingOffered = useTeamSharingOffered()
  const query = useAppStateValue((state) => state.settingsSearchQuery)
  const showCleanup = matchesSettingsSearch(query, [
    getWorkspaceCleanupSettingsSearchParts().botWorkspaces
  ])
  const hostLabel = useSettingsHostLabel(hostScope.target)
  const hostName =
    hostScope.target.kind === 'local' ? translateLocalExecutionHostLabel(hostLabel, t) : hostLabel
  const cliAccess = useHostSetting({
    owner: hostScope.target,
    available: hostScope.available,
    settingKey: 'botGroupCliAccessEnabled',
    localSettings: settings,
    updateLocalSettings: updateHostSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostName, t)
  })
  const cliAccessEnabled = cliAccess.setting.state === 'ready' && cliAccess.setting.value
  const cliAccessDescription =
    cliAccess.setting.state === 'error'
      ? t('components.settings.hostScope.loadFailed', 'Could not load settings for this host.')
      : cliAccess.readOnly || cliAccess.setting.state === 'unsupported'
        ? getHostSettingUnsupportedNote(hostName, t)
        : t(
            'settings.bots.groupCliAccessDescription',
            'Lets Orca CLI commands targeting {{host}} read group conversations, manage groups and members, and send messages as you.',
            { host: hostName }
          )
  const enableRow = (
    <SettingsSwitchRow
      label={t('settings.bots.enable', 'Enable bots')}
      description={
        blocked
          ? t('settings.bots.teamDisabled', 'Bots are turned off by your team.')
          : t(
              'settings.bots.enableDescription',
              'Shows bots on this computer, including bots on your servers, and lets this computer’s bots take messages and run automations. Turning this off hides them; their folders, memory and chats stay where they are.'
            )
      }
      checked={enabled}
      disabled={blocked}
      onChange={() => updateSettings({ botsEnabled: !enabled })}
    />
  )
  return (
    <div className="space-y-8">
      <div>
        {enableRow}
        {enabled ? (
          <SettingsSwitchRow
            label={t('settings.bots.askNewHomeChat', 'Ask before a new Home Chat')}
            description={t(
              'settings.bots.askNewHomeChatDescription',
              'Confirm before New Home Chat replaces the conversation a bot carries.'
            )}
            checked={!settings.skipNewHomeChatConfirm}
            onChange={() =>
              updateSettings({ skipNewHomeChatConfirm: !settings.skipNewHomeChatConfirm })
            }
          />
        ) : null}
        {!blocked && (enabled || hostScope.target.kind === 'environment') ? (
          <SettingsSwitchRow
            label={t('settings.bots.groupCliAccess', 'Allow CLI access to group chats')}
            description={cliAccessDescription}
            checked={cliAccessEnabled}
            disabled={cliAccess.setting.state !== 'ready' || cliAccess.readOnly}
            onChange={() => void cliAccess.update(!cliAccessEnabled)}
          />
        ) : null}
        {enabled && sharingOffered ? (
          <SettingsSwitchRow
            label={t('settings.bots.askRemoveAccess', 'Ask before removing access')}
            description={t(
              'settings.bots.askRemoveAccessDescription',
              'Confirm before someone you shared a bot with loses access.'
            )}
            checked={!settings.skipRemoveAccessConfirm}
            onChange={() =>
              updateSettings({ skipRemoveAccessConfirm: !settings.skipRemoveAccessConfirm })
            }
          />
        ) : null}
      </div>
      {showCleanup ? (
        <div className="space-y-3">
          <SettingsGroupHeader
            title={t('components.settings.workspaceCleanup.automatic.title', 'Automatic cleanup')}
          />
          <WorkspaceCleanupSettingsPane
            key={runtimeTargetEnvironmentId(hostScope.target) ?? 'local'}
            hostScope={hostScope}
            settings={settings}
            updateSettings={updateHostSettings}
            botRuleOnly
          />
        </div>
      ) : null}
      {enabled ? (
        <div className="space-y-6">
          {accounts.map((account) => (
            <BotAccountGroup key={account.email ?? ''} account={account} />
          ))}
          {computers.map((computer) => (
            <BotComputerGroup key={computer.hostId} computer={computer} />
          ))}
        </div>
      ) : null}
    </div>
  )
}
