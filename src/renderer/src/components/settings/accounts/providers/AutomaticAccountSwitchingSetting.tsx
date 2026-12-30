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
  type AutomaticAccountSwitchStrategy,
  type AutomaticAccountSwitchProvider
} from '../../../../../../shared/settings/host-owned-settings'
import type { PausedAccounts } from '../../../../../../shared/settings/paused-accounts'
import { useServerSettingValue } from '../../host-scope/use-host-setting'
import { SettingsRow, SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SettingsTitleWithBadge } from '../../form-controls/SettingsTitleWithBadge'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import type { AccountsPanePaused, AccountsPaneSectionModel } from '../accounts-pane-types'

const EMPTY_PAUSED_ACCOUNTS: PausedAccounts = {}

type HostAutomaticSwitchState = {
  enabled: boolean
  strategy?: AutomaticAccountSwitchStrategy
  pausedAccounts?: PausedAccounts
}

const readSetting = (settings: HostSettingsReply): HostAutomaticSwitchState | undefined => {
  const enabled = readHostOwnedSetting(settings, 'automaticAccountSwitching')
  if (enabled === undefined) {
    return undefined
  }
  return {
    enabled,
    strategy: hostAcceptsSettingWrite(settings, 'automaticAccountSwitchStrategy')
      ? readHostOwnedSetting(settings, 'automaticAccountSwitchStrategy')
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
  const strategy = remote
    ? remote.strategy
    : resolveHostOwnedSetting(settings, 'automaticAccountSwitchStrategy')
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
              void update(patch, { enabled, strategy, pausedAccounts: nextMap })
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
    patch:
      | { automaticAccountSwitching: boolean }
      | { automaticAccountSwitchStrategy: AutomaticAccountSwitchStrategy }
  ) => {
    try {
      await (owner ? update(patch) : updateSettingsOrThrow(patch))
    } catch {
      toast.error(updateFailedMessage)
    }
  }
  return {
    enabled,
    strategy,
    pausedAccounts,
    save: (on: boolean) => save({ automaticAccountSwitching: on }),
    saveStrategy: (next: AutomaticAccountSwitchStrategy) =>
      save({ automaticAccountSwitchStrategy: next })
  }
}

export function AutomaticAccountSwitchingSetting({
  label,
  switching: { enabled, strategy, save: saveSetting, saveStrategy }
}: {
  label: string
  switching: Pick<
    NonNullable<ReturnType<typeof useAutomaticAccountSwitching>>,
    'enabled' | 'save' | 'strategy' | 'saveStrategy'
  >
}): React.JSX.Element {
  const t = useTranslate()
  const [saving, startTransition] = useTransition()
  const strategyLabel = t('accounts.automaticSwitch.strategy', 'Switching order')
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
                  'Drag to change the order when Claude, Codex or Antigravity has two or more saved accounts. You can still switch to paused accounts manually.'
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
      {enabled && strategy && (
        <SearchableSetting title={strategyLabel} forceVisible>
          <SettingsRow
            label={strategyLabel}
            description={
              strategy === 'fixed'
                ? t(
                    'accounts.automaticSwitch.fixedHelp',
                    'Start at the top of the saved list each time.'
                  )
                : t(
                    'accounts.automaticSwitch.rotationHelp',
                    'Start after the current account and wrap around to the top.'
                  )
            }
            control={
              <Select
                value={strategy}
                disabled={saving}
                onValueChange={(value) => {
                  if (value === 'fixed' || value === 'rotation') {
                    startTransition(() => saveStrategy(value))
                  }
                }}
              >
                <SelectTrigger size="sm" aria-label={strategyLabel}>
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="rotation">
                    {t('accounts.automaticSwitch.rotation', 'Rotate in order')}
                  </SelectItem>
                  <SelectItem value="fixed">
                    {t('accounts.automaticSwitch.fixed', 'Fixed priority')}
                  </SelectItem>
                </SelectContent>
              </Select>
            }
          />
        </SearchableSetting>
      )}
    </>
  )
}
