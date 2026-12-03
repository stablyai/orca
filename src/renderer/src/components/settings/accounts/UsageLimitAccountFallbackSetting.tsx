import { useId, useState } from 'react'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { useTranslate } from '@/i18n/use-translate'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { NativeChatAccountFallback } from '../../../../../shared/native-chat/settings/native-chat-account-fallback'
import { Button } from '../../ui/button'
import { Checkbox } from '../../ui/checkbox'
import { Label } from '../../ui/label'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../../ui/select'
import { SettingsRow } from '../form-controls/SettingsFormControls'
import { SettingsGroupSubsection } from '../section-layout/SettingsGroup'
import {
  getHostSettingUnsupportedNote,
  getHostSettingUpdateFailedMessage,
  useHostSetting,
  useSettingsHostLabel
} from '../host-scope/use-host-setting'

type Account = { id: string; email: string; displayName?: string }

async function saveFallback(
  update: (
    change: (current: NativeChatAccountFallback) => NativeChatAccountFallback
  ) => Promise<void>,
  patch: Partial<NativeChatAccountFallback>,
  settled: () => void
): Promise<void> {
  try {
    await update((current) => ({ ...current, ...patch }))
  } finally {
    settled()
  }
}

export function UsageLimitAccountFallbackSetting({
  provider,
  accounts,
  settings,
  owner,
  updateSettings,
  available
}: {
  provider: 'codex' | 'claude' | 'antigravity'
  accounts: Account[]
  settings: GlobalSettings
  owner: RuntimeClientTarget
  updateSettings: (updates: Partial<GlobalSettings>) => Promise<void> | void
  available: boolean
}): React.JSX.Element {
  const t = useTranslate()
  const labelId = useId()
  const [saving, setSaving] = useState(false)
  const hostLabel = useSettingsHostLabel(owner)
  const { setting, updateFromLatest } = useHostSetting({
    owner,
    settingKey: 'nativeChatUsageLimitAccountFallback',
    localSettings: settings,
    updateLocalSettings: updateSettings,
    updateFailedMessage: getHostSettingUpdateFailedMessage(hostLabel, t)
  })
  const value = setting.state === 'ready' ? setting.value : null
  const priority = value?.[provider] ?? []
  const ordered = [
    ...priority.flatMap((id) => accounts.filter((account) => account.id === id)),
    ...accounts.filter((account) => !priority.includes(account.id))
  ]
  const disabled = !available || !value || saving
  const save = async (patch: Partial<NativeChatAccountFallback>) => {
    if (!value || saving) {
      return
    }
    setSaving(true)
    await saveFallback(updateFromLatest, patch, () => setSaving(false))
  }
  const move = (index: number, delta: number) => {
    const next = [...priority]
    const other = index + delta
    if (index < 0 || other < 0 || other >= next.length) {
      return
    }
    ;[next[index], next[other]] = [next[other], next[index]]
    void save({ [provider]: next })
  }
  return (
    <SettingsGroupSubsection
      title={t('accounts.fallback.title', 'Switch accounts automatically on usage limits')}
      description={
        setting.state === 'unsupported'
          ? getHostSettingUnsupportedNote(hostLabel, t)
          : t(
              'accounts.fallback.description',
              'Select accounts in priority order. While a chat waits on a usage limit, Orca checks for quota and changes the selected account for this agent on this host. Requires automatic continuation in Chat settings. With no available account, the chat keeps waiting for reset.'
            )
      }
    >
      {provider === 'antigravity' ? (
        <p className="pb-3 text-xs text-muted-foreground">
          {t(
            'accounts.fallback.agyCachedQuota',
            'Antigravity uses saved quota readings from the last 5 minutes. It skips missing or older readings and never switches accounts just to check quota. Uses saved Google sign-ins only.'
          )}
        </p>
      ) : null}
      <SettingsRow
        label={t('accounts.fallback.interval', 'Check every')}
        labelId={labelId}
        control={
          <Select
            value={String(value?.checkIntervalMinutes ?? 1)}
            disabled={disabled}
            onValueChange={(minutes) => void save({ checkIntervalMinutes: Number(minutes) })}
          >
            <SelectTrigger size="sm" aria-labelledby={labelId}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {[1, 2, 5, 10, 15, 30, 60].map((minutes) => (
                <SelectItem key={minutes} value={String(minutes)}>
                  {t('accounts.fallback.minutes', '{{value0}} min', { value0: minutes })}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        }
      />
      {ordered.map((account) => {
        const index = priority.indexOf(account.id)
        const name = account.displayName || account.email
        const id = `${labelId}-${account.id}`
        return (
          <div key={account.id} className="flex items-center gap-2 py-2">
            <Checkbox
              id={id}
              checked={index !== -1}
              disabled={disabled}
              onCheckedChange={(checked) =>
                void save({
                  [provider]: checked
                    ? [...priority, account.id]
                    : priority.filter((item) => item !== account.id)
                })
              }
            />
            <Label htmlFor={id} className="min-w-0 flex-1 break-all">
              {index !== -1 ? `${index + 1}. ` : ''}
              {name}
            </Label>
            {index !== -1 ? (
              <>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled || index === 0}
                  aria-label={t('accounts.fallback.moveUp', 'Move {{account}} up', {
                    account: name
                  })}
                  onClick={() => move(index, -1)}
                >
                  <ArrowUp />
                </Button>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  disabled={disabled || index === priority.length - 1}
                  aria-label={t('accounts.fallback.moveDown', 'Move {{account}} down', {
                    account: name
                  })}
                  onClick={() => move(index, 1)}
                >
                  <ArrowDown />
                </Button>
              </>
            ) : null}
          </div>
        )
      })}
      {ordered.length === 0 ? (
        <p className="pb-3 text-xs text-muted-foreground">
          {t(
            'accounts.fallback.noAccounts',
            'Add accounts on this host to configure automatic switching.'
          )}
        </p>
      ) : null}
    </SettingsGroupSubsection>
  )
}
