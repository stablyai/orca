import { useTransition } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { useHostSetting } from '../../host-scope/use-host-setting'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

export function ProviderUsagePollingSetting({
  accountOwner,
  settings,
  updateSettingsOrThrow,
  provider
}: Pick<AccountsPaneSectionModel, 'accountOwner' | 'settings' | 'updateSettingsOrThrow'> & {
  provider: 'codex' | 'antigravity'
}): React.JSX.Element | null {
  const t = useTranslate()
  const [saving, startTransition] = useTransition()
  const settingKey =
    provider === 'codex' ? 'codexUsagePollingEnabled' : 'antigravityUsagePollingEnabled'
  const title =
    provider === 'codex'
      ? t('accounts.codex.usagePolling.title', 'Codex usage polling')
      : t('accounts.antigravity.usagePolling.title', 'Antigravity usage polling')
  const description = t(
    'accounts.usagePolling.description',
    'Check quota with the signed-in account. Turning this off stops quota checks and may limit automatic account switching.'
  )
  const { setting, readOnly, update } = useHostSetting({
    owner: accountOwner,
    settingKey,
    localSettings: settings,
    updateLocalSettings: updateSettingsOrThrow,
    updateFailedMessage: t('accounts.usagePolling.saveFailed', 'Could not save usage polling')
  })
  if (setting.state !== 'ready') {
    return null
  }
  return (
    <SearchableSetting title={title} description={description}>
      <SettingsSwitchRow
        label={title}
        description={description}
        ariaLabel={title}
        setting={settingKey}
        checked={setting.value}
        disabled={saving || readOnly}
        onChange={() => startTransition(() => update(!setting.value))}
      />
    </SearchableSetting>
  )
}
