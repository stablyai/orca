import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import { useEffect, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue
} from '@/components/ui/select'
import { useTranslate } from '@/i18n/use-translate'
import { onAutomaticAccountSwitchChanged } from '@/app-shell/ipc-events/runtime-events/runtime-client-events'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  resolveHostOwnedSetting,
  type AutomaticAccountSwitchProvider
} from '../../../../../../shared/settings/host-owned-settings'
import type { PausedAccounts } from '../../../../../../shared/settings/paused-accounts'
import { useServerSettingValue } from '../../host-scope/use-host-setting'
import { SettingsRow, SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SettingsTitleWithBadge } from '../../form-controls/SettingsTitleWithBadge'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import type { AccountsPanePaused, AccountsPaneSectionModel } from '../accounts-pane-types'

const EMPTY_PAUSED_ACCOUNTS: PausedAccounts = {}

type ThresholdKey = 'automaticAccountFiveHourPercent' | 'automaticAccountWeeklyPercent'

type HostAutomaticSwitchState = {
  fiveHour?: number | null
  weekly?: number | null
  enabled: boolean
  pausedAccounts?: PausedAccounts
}

const readSetting = (settings: HostSettingsReply): HostAutomaticSwitchState | undefined => {
  const enabled = readHostOwnedSetting(settings, 'automaticAccountSwitching')
  if (enabled === undefined) {
    return undefined
  }
  return {
    enabled,
    fiveHour: hostAcceptsSettingWrite(settings, 'automaticAccountFiveHourPercent')
      ? readHostOwnedSetting(settings, 'automaticAccountFiveHourPercent')
      : undefined,
    weekly: hostAcceptsSettingWrite(settings, 'automaticAccountWeeklyPercent')
      ? readHostOwnedSetting(settings, 'automaticAccountWeeklyPercent')
      : undefined,
    pausedAccounts: hostAcceptsSettingWrite(settings, 'pausedAccounts')
      ? readHostOwnedSetting(settings, 'pausedAccounts')
      : undefined
  }
}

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
  const [localPendingPaused, setLocalPendingPaused] = useState<PausedAccounts | null>(null)
  const localGenerationRef = useRef(0)

  if (!available || (owner && setting.state !== 'ready')) {
    return null
  }
  const remote = owner && setting.state === 'ready' ? setting.value : undefined
  const enabled = remote?.enabled ?? settings.automaticAccountSwitching === true
  const fiveHour = remote
    ? remote.fiveHour
    : resolveHostOwnedSetting(settings, 'automaticAccountFiveHourPercent')
  const weekly = remote
    ? remote.weekly
    : resolveHostOwnedSetting(settings, 'automaticAccountWeeklyPercent')
  const pausedValue = remote
    ? remote.pausedAccounts
    : (localPendingPaused ?? settings.pausedAccounts ?? EMPTY_PAUSED_ACCOUNTS)

  const pausedAccounts: AccountsPanePaused | undefined =
    enabled && pausedValue !== undefined
      ? {
          isPaused: (provider, id) => pausedValue[provider]?.includes(id) === true,
          toggle: (provider: AutomaticAccountSwitchProvider, id: string) => {
            const current = pausedValue[provider] ?? []
            const nextIds = current.includes(id)
              ? current.filter((entry) => entry !== id)
              : [...current, id]
            const nextMap: PausedAccounts = { ...pausedValue, [provider]: nextIds }
            const patch = { pausedAccounts: { [provider]: nextIds } }
            if (owner) {
              void update(patch, {
                enabled,
                fiveHour,
                weekly,
                pausedAccounts: nextMap
              })
              return
            }
            const generation = ++localGenerationRef.current
            setLocalPendingPaused(nextMap)
            void Promise.resolve(updateSettingsOrThrow(patch))
              .catch((error) => {
                toast.error(updateFailedMessage, { description: errorMessage(error) })
              })
              .finally(() => {
                if (generation === localGenerationRef.current) {
                  setLocalPendingPaused(null)
                }
              })
          }
        }
      : undefined

  const save = async (
    patch: Partial<Record<ThresholdKey, number | null>> | { automaticAccountSwitching: boolean }
  ) => {
    try {
      await (owner ? update(patch) : updateSettingsOrThrow(patch))
    } catch {
      toast.error(updateFailedMessage)
    }
  }
  return {
    enabled,
    fiveHour,
    weekly,
    saveThreshold: (key: ThresholdKey, percent: number | null) => save({ [key]: percent }),
    pausedAccounts,
    save: (on: boolean) => save({ automaticAccountSwitching: on })
  }
}

export function AutomaticAccountSwitchingSetting({
  label,
  switching: { enabled, fiveHour, weekly, saveThreshold, save: saveSetting }
}: {
  label: string
  switching: Pick<
    NonNullable<ReturnType<typeof useAutomaticAccountSwitching>>,
    'enabled' | 'save' | 'fiveHour' | 'weekly' | 'saveThreshold'
  >
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, startTransition] = useTransition()
  const threshold = (
    key: ThresholdKey,
    value: number | null | undefined,
    title: string,
    description: string
  ) =>
    enabled &&
    value !== undefined && (
      <SearchableSetting title={title} forceVisible>
        <SettingsRow
          label={title}
          description={description}
          control={
            <Select
              value={value === null ? 'off' : String(value)}
              disabled={saving}
              onValueChange={(next) =>
                startTransition(() => saveThreshold(key, next === 'off' ? null : Number(next)))
              }
            >
              <SelectTrigger size="sm" aria-label={title}>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="off">{t('accounts.automaticSwitch.off', 'Off')}</SelectItem>
                {Array.from({ length: 99 }, (_, index) => 99 - index).map((percent) => (
                  <SelectItem key={percent} value={String(percent)}>
                    {percent}%
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          }
        />
      </SearchableSetting>
    )
  const badge = t('auto.hooks.useSettingsNavigationMetadata.40d80bad8a', 'Beta')
  return (
    <>
      <SearchableSetting id="accounts-automatic-switch" title={label} forceVisible>
        <SettingsSwitchRow
          label={
            <SettingsTitleWithBadge
              title={
                <>
                  <span className="@max-[440px]/providers:hidden">{label}</span>
                  <span className="@min-[440px]/providers:hidden">
                    {t('accounts.directory.autoShort', 'Auto-switch')}
                  </span>
                </>
              }
              badge={badge}
            />
          }
          description={
            enabled
              ? t(
                  'accounts.directory.order',
                  'Drag to set priority when Claude, Codex or Antigravity has two or more saved accounts. You can still switch to paused accounts manually.'
                )
              : t(
                  'accounts.directory.auto',
                  'Try the next eligible account when a usage limit is reached.'
                )
          }
          ariaLabel={label}
          checked={enabled}
          disabled={saving}
          onChange={() => startTransition(() => saveSetting(!enabled))}
        />
      </SearchableSetting>
      {threshold(
        'automaticAccountFiveHourPercent',
        fiveHour,
        t('accounts.automaticSwitch.fiveHour', 'Switch at 5-hour usage'),
        t(
          'accounts.automaticSwitch.fiveHourHelp',
          'For new Claude and Codex launches, switch early if another saved account has more room.'
        )
      )}
      {threshold(
        'automaticAccountWeeklyPercent',
        weekly,
        t('accounts.automaticSwitch.weekly', 'Switch at weekly usage'),
        t(
          'accounts.automaticSwitch.weeklyHelp',
          'Either threshold can trigger a switch. Both accounts need recent usage for both periods.'
        )
      )}
    </>
  )
}
