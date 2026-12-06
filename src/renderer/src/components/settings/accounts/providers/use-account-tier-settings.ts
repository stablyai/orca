import { useEffect, useTransition } from 'react'
import { toast } from 'sonner'
import { useTranslate } from '@/i18n/use-translate'
import { onAccountTiersChanged } from '@/runtime/rpc/subscriptions/runtime-client-events'
import { onProviderAccountOrderChanged } from '@/lib/provider-account-order-window-event'
import { toRuntimeExecutionHostId } from '../../../../../../shared/execution-host/execution-host'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting
} from '../../../../../../shared/settings/host-owned-settings'
import type { GlobalSettings } from '../../../../../../shared/settings/global-settings-types'
import { useServerSettingValue, type HostSettingsReply } from '../../host-scope/use-host-setting'
import type { AccountsPaneSectionModel } from '../accounts-pane-types'

type TierSettings = Pick<
  GlobalSettings,
  'providerAccountTiers' | 'reserveAllowed' | 'providerAccountOrder'
>

function readTierSettings(settings: HostSettingsReply): TierSettings | undefined {
  if (!hostAcceptsSettingWrite(settings, 'providerAccountTiers')) {
    return undefined
  }
  return {
    providerAccountTiers: readHostOwnedSetting(settings, 'providerAccountTiers'),
    reserveAllowed: readHostOwnedSetting(settings, 'reserveAllowed'),
    providerAccountOrder: readHostOwnedSetting(settings, 'providerAccountOrder')
  }
}

export function useAccountTierSettings(
  environmentId: string | null,
  model: Pick<AccountsPaneSectionModel, 'settings' | 'updateSettingsOrThrow'>
) {
  const t = useTranslate()
  const updateFailedMessage = t('accounts.tiers.saveFailed', 'Could not save account tiers')
  const { setting, retry, update } = useServerSettingValue({
    environmentId,
    read: readTierSettings,
    updateFailedMessage
  })
  useEffect(() => {
    if (!environmentId) {
      return
    }
    const host = toRuntimeExecutionHostId(environmentId)
    const stopTiers = onAccountTiersChanged(retry, host)
    const stopOrder = onProviderAccountOrderChanged(retry, host)
    return () => {
      stopTiers()
      stopOrder()
    }
  }, [environmentId, retry])
  const [saving, startTransition] = useTransition()
  const value = environmentId
    ? setting.state === 'ready'
      ? setting.value
      : undefined
    : model.settings
  if (!value) {
    return null
  }
  return {
    value,
    saving,
    save(patch: TierSettings) {
      if (saving) {
        return
      }
      startTransition(async () => {
        if (environmentId) {
          await update(patch).catch(() => {})
        } else {
          try {
            await model.updateSettingsOrThrow(patch)
          } catch {
            toast.error(updateFailedMessage)
          }
        }
      })
    }
  }
}
