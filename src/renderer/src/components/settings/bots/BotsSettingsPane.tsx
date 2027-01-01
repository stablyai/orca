import { LOCAL_EXECUTION_HOST_ID } from '#shared/execution-host/execution-host'
import { toast } from 'sonner'
import { errorMessage } from '#shared/errors/error-message'
import type { ReactNode } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { botQueueFollowUps } from '../../../../../shared/bots/settings/bot-follow-up-behavior'
import {
  DEFAULT_ACTIVITY_SIDEBAR_HISTORY_LIMIT,
  MAX_ACTIVITY_SIDEBAR_HISTORY_LIMIT,
  MIN_ACTIVITY_SIDEBAR_HISTORY_LIMIT,
  resolveActivitySidebarHistoryLimit
} from '#shared/settings/activity-history-limit'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { useTranslate } from '@/i18n/use-translate'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { useTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStoreKey } from '@/store/use-app-store-keys'
import { NumberField, SettingsSwitchRow } from '../form-controls/SettingsFormControls'
import { SearchableSetting } from '../section-layout/SearchableSetting'
import type { SettingsHostScope } from '@/runtime/hosts/selection/settings-host-scope'
import { matchesSettingsSearch } from '../search/settings-search'
import { SettingsGroup, SettingsGroupHeader } from '../section-layout/SettingsGroup'
import { WorkspaceCleanupSettingsPane } from '../workspace-cleanup/WorkspaceCleanupSettingsPane'
import {
  botsSearchKeywords,
  getWorkspaceCleanupSettingsSearchParts
} from '../workspace-cleanup/workspace-cleanup-settings-search'
import { useBotSettingsAccounts, useBotSettingsComputers } from './bot-settings-computers'
import { BotAccountGroup, BotComputerGroups } from './BotSettingsGroups'
import { BotWorkChoiceDefaultRows } from './BotWorkChoiceRows'

/** The bots switch and this computer's bot settings, then each Orca account and each computer with bots. */
export function BotsSettingsPane({
  settings,
  updateSettings,
  updateSettingsOrThrow,
  cleanupHostScope,
  cleanupHostPicker
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  updateSettingsOrThrow: (updates: Partial<GlobalSettings>) => Promise<void> | void
  cleanupHostScope: SettingsHostScope
  cleanupHostPicker?: ReactNode
}): React.JSX.Element {
  const t = useTranslate()
  const computers = useBotSettingsComputers()
  const accounts = useBotSettingsAccounts(computers)
  const blocked = useOrcaTeamFeatureBlocked(ORCA_CLOUD_TEAM_POLICY_FLAGS.bots)
  const enabled = !blocked && settings.botsEnabled !== false
  const sharingOffered = useTeamSharingOffered()
  const query = useAppStoreKey('settingsSearchQuery')
  const showCleanup = matchesSettingsSearch(query, [
    getWorkspaceCleanupSettingsSearchParts().botWorkspaces
  ])
  const enableRow = (
    <SettingsSwitchRow
      label={t('settings.bots.enable', 'Enable bots')}
      description={
        blocked
          ? t('settings.bots.teamDisabled', 'Bots are turned off by your team.')
          : t(
              'settings.bots.enableDescription',
              'Show local and remote bots and let local bots receive messages and run automations. Turning this off hides bots but keeps files, memory and chats.'
            )
      }
      checked={enabled}
      disabled={blocked}
      onChange={() => updateSettings({ botsEnabled: !enabled })}
    />
  )
  return (
    <div className="flex flex-col gap-10">
      <SettingsGroup>
        {enableRow}
        {enabled ? (
          <SettingsSwitchRow
            label={t('settings.bots.askAgentSwitch', 'Ask before switching a bot’s agent')}
            description={t(
              'settings.bots.askAgentSwitchDescription',
              'Switching agents in Home Chat also changes the bot’s default agent.'
            )}
            checked={!settings.skipBotAgentSwitchConfirm}
            onChange={() =>
              updateSettings({ skipBotAgentSwitchConfirm: !settings.skipBotAgentSwitchConfirm })
            }
          />
        ) : null}
        {enabled ? (
          <SettingsSwitchRow
            label={t('settings.bots.queueFollowUps', 'Queue follow-ups while a bot works')}
            description={t(
              'settings.bots.queueFollowUpsDescription',
              'Wait until the bot finishes. When off, it reads follow-ups at its next step. Slack is unaffected.'
            )}
            checked={botQueueFollowUps(settings)}
            onChange={() =>
              updateSettings({ botFollowUps: botQueueFollowUps(settings) ? 'steer' : 'queue' })
            }
          />
        ) : null}
        {enabled ? (
          <BotWorkChoiceDefaultRows
            hostId={LOCAL_EXECUTION_HOST_ID}
            settings={settings}
            onChange={async (updates) => {
              try {
                await updateSettingsOrThrow(updates)
              } catch (error) {
                toast.error(
                  t('settings.bots.defaultSaveFailed', 'Couldn’t save this setting for your bots.'),
                  { description: errorMessage(error) }
                )
              }
            }}
          />
        ) : null}
        {enabled ? (
          <SearchableSetting
            id="bots-activity-history-limit"
            title={t('settings.bots.activityHistoryLimit', 'Activity sidebar history limit')}
            description={t(
              'settings.bots.activityHistoryLimitDescription',
              'Initial number of waits shown in each ended and archived one-time bot wait list in the Activity sidebar. Use Show more to expand; pending waits, running jobs, and recurring schedules are always shown.'
            )}
            keywords={[
              ...botsSearchKeywords(),
              t('settings.bots.activityHistoryLimitKeywordActivity', 'activity'),
              t('settings.bots.activityHistoryLimitKeywordHistory', 'history'),
              t('settings.bots.activityHistoryLimitKeywordArchive', 'archive'),
              t('settings.bots.activityHistoryLimitKeywordWaits', 'waits')
            ]}
          >
            <NumberField
              label={t('settings.bots.activityHistoryLimit', 'Activity sidebar history limit')}
              description={t(
                'settings.bots.activityHistoryLimitDescription',
                'Initial number of waits shown in each ended and archived one-time bot wait list in the Activity sidebar. Use Show more to expand; pending waits, running jobs, and recurring schedules are always shown.'
              )}
              value={resolveActivitySidebarHistoryLimit(settings.activitySidebarHistoryLimit)}
              defaultValue={DEFAULT_ACTIVITY_SIDEBAR_HISTORY_LIMIT}
              min={MIN_ACTIVITY_SIDEBAR_HISTORY_LIMIT}
              max={MAX_ACTIVITY_SIDEBAR_HISTORY_LIMIT}
              integer
              onChange={(value) => updateSettings({ activitySidebarHistoryLimit: value })}
            />
          </SearchableSetting>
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
      </SettingsGroup>
      {showCleanup ? (
        <div className="space-y-3">
          <SettingsGroupHeader
            title={t('components.settings.workspaceCleanup.automatic.title', 'Automatic cleanup')}
            action={cleanupHostPicker}
            wrapAction
          />
          <WorkspaceCleanupSettingsPane
            key={runtimeTargetEnvironmentId(cleanupHostScope.target) ?? 'local'}
            hostScope={cleanupHostScope}
            settings={settings}
            updateSettings={updateSettingsOrThrow}
            botRuleOnly
          />
        </div>
      ) : null}
      {enabled
        ? accounts.map((account) => <BotAccountGroup key={account.email ?? ''} account={account} />)
        : null}
      {enabled ? <BotComputerGroups computers={computers} /> : null}
    </div>
  )
}
