import { useTransition } from 'react'
import { useTranslate } from '@/i18n/use-translate'
import { Button } from '../../../ui/button'
import { Switch } from '../../../ui/switch'
import { UsagePollingRow } from './UsagePollingRow'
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
  const { setting, readOnly, retry, update } = useHostSetting({
    owner: accountOwner,
    settingKey,
    localSettings: settings,
    updateLocalSettings: updateSettingsOrThrow,
    updateFailedMessage: t('accounts.usagePolling.saveFailed', 'Could not save usage polling')
  })
  if (setting.state === 'loading' || setting.state === 'unsupported') {
    return null
  }
  const id = `usage-polling-${provider}`
  const retryLabel = t('common.retry', 'Retry')
  return (
    <UsagePollingRow
      id={id}
      title={title}
      description={description}
      aboutLabel={t('accounts.usagePolling.about', 'About {{title}}', { title })}
    >
      {setting.state === 'error' ? (
        <div className="flex items-center gap-2">
          <span role="alert" className="text-xs text-destructive">
            {t('accounts.usagePolling.loadFailed', 'Could not load usage polling')}
          </span>
          {retry && (
            <Button id={id} aria-label={retryLabel} variant="outline" size="sm" onClick={retry}>
              {retryLabel}
            </Button>
          )}
        </div>
      ) : (
        <Switch
          id={id}
          aria-describedby={`${id}-description`}
          checked={setting.value}
          disabled={saving || readOnly}
          onCheckedChange={(checked) => startTransition(() => update(checked))}
        />
      )}
    </UsagePollingRow>
  )
}
