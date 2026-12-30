import type { HostSettingsReply } from '#shared/rpc-contract/client-ui/client-settings-rpc-results'
import { useEffect, useOptimistic, useTransition } from 'react'
import { toast } from 'sonner'
import { onProviderAccountOrderChanged } from '@/lib/provider-account-order-window-event'
import type { Translate } from '@/i18n/use-translate'
import {
  applyProviderAccountViewOrder,
  normalizeProviderAccountOrder,
  type OrderedAccountProvider,
  type ProviderAccountOrder
} from '../../../../../shared/agent-accounts/provider-account-order'
import { getManagedAccountPrimaryLabel } from '../../../../../shared/agent-accounts/managed-account-display-names'
import { errorMessage } from '../../../../../shared/errors/error-message'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import { readHostOwnedSetting } from '../../../../../shared/settings/host-owned-settings'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import { useServerSettingValue } from '../host-scope/use-host-setting'
import type { SavedAccountReorder } from './sortable-account-rows'

export type AccountsPaneOrder = {
  value: ProviderAccountOrder
  saving?: boolean
  save?: (provider: OrderedAccountProvider, ids: string[]) => void
}

const EMPTY_ORDER: ProviderAccountOrder = {}
// COMPAT: older hosts omit boolean automaticAccountSwitching and reject order/auto-switch when experiment is false.
const readAccountOrder = (settings: HostSettingsReply) =>
  typeof settings.automaticAccountSwitching !== 'boolean' &&
  'experimentalAccountSwitching' in settings &&
  settings.experimentalAccountSwitching === false
    ? undefined
    : readHostOwnedSetting(settings, 'providerAccountOrder')

export function useAccountsPaneOrder(
  environmentId: string | null,
  settings: GlobalSettings,
  updateLocal: (updates: Partial<GlobalSettings>) => Promise<void> | void,
  reloadRoster: () => void,
  t: Translate
): AccountsPaneOrder | undefined {
  const updateFailedMessage = t('accounts.order.saveFailed', 'Could not save account order')
  const { setting, retry, update } = useServerSettingValue({
    environmentId,
    read: readAccountOrder,
    updateFailedMessage
  })
  useEffect(
    () =>
      environmentId
        ? onProviderAccountOrderChanged(retry, toRuntimeExecutionHostId(environmentId))
        : undefined,
    [environmentId, retry]
  )
  const saved = environmentId
    ? setting.state === 'ready'
      ? setting.value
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
          const updates = { providerAccountOrder: patch }
          await (environmentId ? update(updates, undefined, reloadRoster) : updateLocal(updates))
        } catch (error) {
          toast.error(updateFailedMessage, { description: errorMessage(error) })
          reloadRoster()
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
  disabled: boolean,
  paused?: (account: T) => boolean
): { accounts: readonly T[]; reorder?: SavedAccountReorder<T> } {
  if (!ordering) {
    return { accounts: visible }
  }
  const ids = ordering.value[provider]
  const accounts = normalizeProviderAccountOrder(visible, ids)
  const { save } = ordering
  if (!save) {
    return { accounts }
  }
  return {
    accounts,
    reorder: {
      label: getManagedAccountPrimaryLabel,
      saving: disabled || ordering.saving,
      paused,
      move: (next) => save(provider, applyProviderAccountViewOrder(roster, ids, next))
    }
  }
}
