import { useEffect, useTransition } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { onAutomaticAccountSwitchChanged } from '@/runtime/rpc/subscriptions/runtime-client-events'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import { readHostOwnedSetting } from '../../../../../../shared/settings/host-owned-settings'
import { useServerSettingValue, type HostSettingsReply } from '../../host-scope/use-host-setting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SettingsTitleWithBadge } from '../../form-controls/SettingsTitleWithBadge'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'
import { usePausedAccounts } from '../account-pause-button'

const readSetting = (settings: HostSettingsReply) =>
  readHostOwnedSetting(settings, 'automaticAccountSwitching')

export function useAutomaticAccountSwitching({
  available,
  environmentId,
  settings,
  updateSettingsOrThrow
}: {
  available: boolean
  environmentId: string | null
} & Pick<AccountsPaneSectionModel, 'settings' | 'updateSettingsOrThrow'>) {
  const t = useTranslate()
  const owner = available ? environmentId : null
  const updateFailedMessage = t(
    'accounts.automaticSwitch.saveFailed',
    'Could not save automatic account switching'
  )
  const { setting, retry, update } = useServerSettingValue({
    environmentId: owner,
    read: readSetting,
    updateFailedMessage
  })
  useEffect(
    () =>
      owner ? onAutomaticAccountSwitchChanged(retry, toRuntimeExecutionHostId(owner)) : undefined,
    [owner, retry]
  )
  const value = setting.state === 'ready' ? setting.value : settings.automaticAccountSwitching
  const enabled = value === true
  const pausedAccounts = usePausedAccounts({
    available,
    enabled: available && (!owner || setting.state === 'ready') && enabled,
    environmentId,
    settings,
    updateSettingsOrThrow
  })
  if (!available || (owner && setting.state !== 'ready')) {
    return null
  }
  return {
    enabled,
    pausedAccounts: pausedAccounts ?? undefined,
    save: async (on: boolean) => {
      const patch = { automaticAccountSwitching: on }
      try {
        await (owner ? update(patch) : updateSettingsOrThrow(patch))
      } catch {
        toast.error(updateFailedMessage)
      }
    }
  }
}

export function AutomaticAccountSwitchingSetting({
  label,
  switching: { enabled, save: saveSetting }
}: {
  label: string
  switching: Pick<NonNullable<ReturnType<typeof useAutomaticAccountSwitching>>, 'enabled' | 'save'>
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, startTransition] = useTransition()
  const badge = t('auto.hooks.useSettingsNavigationMetadata.40d80bad8a', 'Beta')
  return (
    <div id="accounts-automatic-switch" className="scroll-mt-6">
      <SettingsGroup>
        <SearchableSetting title={label} forceVisible>
          <SettingsSwitchRow
            label={<SettingsTitleWithBadge title={label} badge={badge} />}
            ariaLabel={label}
            checked={enabled}
            disabled={saving}
            onChange={() => startTransition(() => saveSetting(!enabled))}
          />
        </SearchableSetting>
      </SettingsGroup>
    </div>
  )
}
