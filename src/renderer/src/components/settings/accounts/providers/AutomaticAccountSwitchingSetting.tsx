import { useEffect, useId, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { isKeyboardOrVirtualFocus } from '@/lib/keyboard/keyboard-input-modality'
import { onAutomaticAccountSwitchChanged } from '@/runtime/rpc/subscriptions/runtime-client-events'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  type AutomaticAccountSwitchProvider
} from '../../../../../../shared/settings/host-owned-settings'
import type { PausedAccounts } from '../../../../../../shared/settings/paused-accounts'
import { useServerSettingValue, type HostSettingsReply } from '../../host-scope/use-host-setting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { Tooltip, TooltipContent, TooltipTrigger } from '../../../ui/tooltip'
import type { AccountsPanePaused, AccountsPaneSectionModel } from '../accounts-pane-types'

const EMPTY_PAUSED_ACCOUNTS: PausedAccounts = {}

type HostAutomaticSwitchState = {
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
  const enabled = owner
    ? setting.state === 'ready' && setting.value.enabled
    : settings.automaticAccountSwitching === true
  const pausedValue = owner
    ? setting.state === 'ready'
      ? setting.value.pausedAccounts
      : undefined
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
              void update(patch, { enabled, pausedAccounts: nextMap })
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

  return {
    enabled,
    pausedAccounts,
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
  const [focused, setFocused] = useState(false)
  const [hovered, setHovered] = useState(false)
  const descriptionId = useId()
  const description = t(
    'accounts.directory.auto',
    'Try the next eligible account when a usage limit is reached.'
  )
  const name = (
    <>
      <span className="@max-[440px]/providers:hidden">{label}</span>
      <span className="@min-[440px]/providers:hidden">
        {t('accounts.directory.autoShort', 'Auto-switch')}
      </span>
    </>
  )
  return (
    <div
      id="accounts-automatic-switch"
      className="scroll-mt-6"
      onFocus={() => setFocused(isKeyboardOrVirtualFocus())}
      onBlur={() => setFocused(false)}
    >
      <SearchableSetting title={label} forceVisible>
        <SettingsSwitchRow
          className="py-3"
          label={
            enabled ? (
              <Tooltip open={focused || hovered} onOpenChange={setHovered}>
                <TooltipTrigger asChild>
                  <span>
                    {name}
                    <span id={descriptionId} hidden>
                      {description}
                    </span>
                  </span>
                </TooltipTrigger>
                <TooltipContent side="top" sideOffset={4}>
                  {description}
                </TooltipContent>
              </Tooltip>
            ) : (
              <span>{name}</span>
            )
          }
          description={enabled ? undefined : description}
          describedBy={enabled ? descriptionId : undefined}
          ariaLabel={label}
          checked={enabled}
          disabled={saving}
          onChange={() => startTransition(() => saveSetting(!enabled))}
        />
      </SearchableSetting>
    </div>
  )
}
