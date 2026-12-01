import { useOptimistic, useTransition } from 'react'
import { toast } from 'sonner'
import type { Translate } from '@/i18n/use-translate'
import {
  applyProviderAccountViewOrder,
  normalizeProviderAccountOrder,
  type OrderedAccountProvider,
  type ProviderAccountOrder
} from '../../../../../shared/agent-accounts/provider-account-order'
import { getManagedAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { readHostOwnedSetting } from '../../../../../shared/settings/host-owned-settings'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useServerSettingValue, type HostSettingsReply } from '../host-scope/use-host-setting'
import type { SavedAccountReorder } from './sortable-account-rows'

export type AccountsPaneOrder = {
  value: ProviderAccountOrder
  saving?: boolean
  save: (provider: OrderedAccountProvider, ids: string[]) => void
}

const EMPTY_ORDER: ProviderAccountOrder = {}
const readAccountOrder = (settings: HostSettingsReply) =>
  readHostOwnedSetting(settings, 'providerAccountOrder')

export function useAccountsPaneOrder(
  environmentId: string | null,
  settings: GlobalSettings,
  updateLocal: (updates: Partial<GlobalSettings>) => Promise<void> | void,
  t: Translate
): AccountsPaneOrder | undefined {
  const updateFailedMessage = t('accounts.order.saveFailed', 'Could not save account order')
  const remote = useServerSettingValue({
    environmentId,
    read: readAccountOrder,
    updateFailedMessage
  })
  const saved = environmentId
    ? remote.setting.state === 'ready'
      ? remote.setting.value
      : undefined
    : (settings.providerAccountOrder ?? EMPTY_ORDER)
  const [saving, startTransition] = useTransition()
  const [value, showOrder] = useOptimistic(
    saved ?? EMPTY_ORDER,
    (current, patch: ProviderAccountOrder) => ({ ...current, ...patch })
  )
  if (!saved) {
    return undefined
  }
  return {
    value,
    saving,
    save: (provider, ids) => {
      if (saving) {
        return
      }
      startTransition(async () => {
        const patch = { [provider]: ids }
        showOrder(patch)
        try {
          if (environmentId) {
            await remote.update({ providerAccountOrder: patch })
          } else {
            await updateLocal({ providerAccountOrder: patch })
          }
        } catch (error) {
          toast.error(updateFailedMessage, { description: errorMessage(error) })
        }
      })
    }
  }
}

export function orderedAccountList<
  T extends { id: string; email: string; displayName?: string | null }
>(
  ordering: AccountsPaneOrder | undefined,
  provider: OrderedAccountProvider,
  roster: readonly T[],
  visible: readonly T[],
  disabled: boolean
): { accounts: readonly T[]; reorder?: SavedAccountReorder<T> } {
  const ids = ordering?.value[provider]
  return {
    accounts: normalizeProviderAccountOrder(visible, ids),
    reorder: ordering
      ? {
          label: getManagedAccountPrimaryLabel,
          saving: disabled || ordering.saving,
          move: (next) => ordering.save(provider, applyProviderAccountViewOrder(roster, ids, next))
        }
      : undefined
  }
}
