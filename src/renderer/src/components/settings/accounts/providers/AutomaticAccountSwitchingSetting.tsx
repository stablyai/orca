import { useEffect, useRef, useState, useTransition } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { onAutomaticAccountSwitchChanged } from '@/runtime/rpc/subscriptions/runtime-client-events'
import { useAppStore } from '@/store/index'
import { errorMessage } from '../../../../../../shared/errors/error-message'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import type { RuntimeClientTarget } from '../../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  type AutomaticAccountSwitchProvider
} from '../../../../../../shared/settings/host-owned-settings'
import type { PausedAccounts } from '../../../../../../shared/settings/paused-accounts'
import { useServerSettingValue, type HostSettingsReply } from '../../host-scope/use-host-setting'
import { SettingsSwitchRow } from '../../form-controls/SettingsFormControls'
import { SearchableSetting } from '../../section-layout/SearchableSetting'
import { SettingsGroup } from '../../section-layout/SettingsGroup'
import type { AccountsPanePaused } from '../account-pause-button'

export const AUTOMATIC_ACCOUNT_SWITCH_SECTION_ID = 'accounts-automatic-switch'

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

export function openAutomaticAccountSwitchSetting(hostScope: RuntimeClientTarget): void {
  const { openSettingsTarget, openSettingsPage } = useAppStore.getState()
  openSettingsTarget({
    pane: 'accounts',
    repoId: null,
    hostScope,
    sectionId: AUTOMATIC_ACCOUNT_SWITCH_SECTION_ID
  })
  openSettingsPage()
}

export function useAutomaticAccountSwitching({
  available,
  environmentId,
  settings,
  localEnabled,
  updateSettingsOrThrow
}: {
  available: boolean
  environmentId: string | null
  settings?: Pick<GlobalSettings, 'automaticAccountSwitching' | 'pausedAccounts'> | null
  localEnabled?: boolean
  updateSettingsOrThrow: (updates: Partial<GlobalSettings>) => Promise<unknown> | void
}) {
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
    : (localEnabled ?? settings?.automaticAccountSwitching === true)
  const pausedValue = owner
    ? setting.state === 'ready'
      ? setting.value.pausedAccounts
      : undefined
    : (localPendingPaused ?? settings?.pausedAccounts ?? EMPTY_PAUSED_ACCOUNTS)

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
        let failed = false
        await (owner
          ? update(patch, undefined, () => {
              failed = true
            })
          : updateSettingsOrThrow(patch))
        if (on && !failed) {
          useAppStore.getState().dismissAutomaticAccountSwitchNotice()
        }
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
  const [saving, startTransition] = useTransition()
  return (
    <div id={AUTOMATIC_ACCOUNT_SWITCH_SECTION_ID} className="scroll-mt-6">
      <SettingsGroup>
        <SearchableSetting title={label} forceVisible>
          <SettingsSwitchRow
            label={label}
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
