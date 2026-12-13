import type { ReactNode } from 'react'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  normalizeBotItemInitialScrollPosition,
  type BotItemInitialScrollPosition
} from '../../../../../shared/bots/bot-item-scroll-position'
import { ORCA_CLOUD_TEAM_POLICY_FLAGS } from '../../../../../shared/orca-profiles/orca-cloud-team-policy'
import { useTranslate } from '@/i18n/use-translate'
import { useOrcaTeamFeatureBlocked } from '@/lib/orca-team-policy'
import { useTeamSharingOffered } from '@/runtime/hosts/shared-bot-hosts/shared-bot-host-catalog'
import { runtimeTargetEnvironmentId } from '@/runtime/rpc/targets/runtime-client-target'
import { useAppStateValue } from '@/store/retained-views/app-state-view'
import {
  SettingsRow,
  SettingsSegmentedControl,
  SettingsSwitchRow
} from '../form-controls/SettingsFormControls'
import type { SettingsHostScope } from '../host-scope/settings-host-scope'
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
  updateCleanupSettings,
  cleanupHostScope,
  cleanupHostPicker
}: {
  settings: GlobalSettings
  updateSettings: (updates: Partial<GlobalSettings>) => void
  updateCleanupSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  cleanupHostScope: SettingsHostScope
  cleanupHostPicker?: ReactNode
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
          <SettingsRow
            label={t('settings.bots.itemInitialScroll', 'Open item activity at')}
            description={t(
              'settings.bots.itemInitialScrollDescription',
              'Choose whether opening a bot item starts at the latest activity or right after your last reply.'
            )}
            control={
              <SettingsSegmentedControl<BotItemInitialScrollPosition>
                ariaLabel={t('settings.bots.itemInitialScroll', 'Open item activity at')}
                value={normalizeBotItemInitialScrollPosition(settings.botItemInitialScrollPosition)}
                onChange={(botItemInitialScrollPosition) =>
                  updateSettings({ botItemInitialScrollPosition })
                }
                options={[
                  {
                    value: 'bottom',
                    label: t('settings.bots.itemInitialScrollBottom', 'Bottom')
                  },
                  {
                    value: 'last-reply',
                    label: t('settings.bots.itemInitialScrollLastReply', 'After last reply')
                  }
                ]}
              />
            }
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
            action={cleanupHostPicker}
            wrapAction
          />
          <WorkspaceCleanupSettingsPane
            key={runtimeTargetEnvironmentId(cleanupHostScope.target) ?? 'local'}
            hostScope={cleanupHostScope}
            settings={settings}
            updateSettings={updateCleanupSettings}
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
