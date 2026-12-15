import { useEffect } from 'react'
import { useAppStore } from '@/store'
import { onAutomaticAccountSwitchChanged } from '@/runtime/rpc/subscriptions/runtime-client-events'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  type AutomaticAccountSwitchProvider
} from '../../../../../shared/settings/host-owned-settings'
import type { PausedAccounts } from '../../../../../shared/settings/paused-accounts'
import {
  useServerSettingValue,
  type HostSettingsReply
} from '../../settings/host-scope/use-host-setting'

const EMPTY_PAUSED_ACCOUNTS: PausedAccounts = {}

type HostPausedState = {
  enabled: boolean
  pausedAccounts?: PausedAccounts
}

const readPausedState = (settings: HostSettingsReply | undefined): HostPausedState | undefined => {
  if (!settings || typeof settings !== 'object') {
    return undefined
  }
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

/** Paused account IDs for the active owner while automatic switching is on, or null when off/closed. */
export function useHostPausedAccounts(
  environmentId: string | null,
  enabled: boolean
): PausedAccounts | null {
  const remoteOwner = enabled ? environmentId : null
  const localPaused = useAppStore((s) =>
    enabled && !environmentId && s.settings?.automaticAccountSwitching === true
      ? (s.settings.pausedAccounts ?? EMPTY_PAUSED_ACCOUNTS)
      : null
  )
  const { setting, retry } = useServerSettingValue({
    environmentId: remoteOwner,
    read: readPausedState,
    updateFailedMessage: ''
  })
  useEffect(
    () =>
      remoteOwner
        ? onAutomaticAccountSwitchChanged(retry, toRuntimeExecutionHostId(remoteOwner))
        : undefined,
    [remoteOwner, retry]
  )
  if (!enabled) {
    return null
  }
  if (!remoteOwner) {
    return localPaused
  }
  return setting.state === 'ready' && setting.value.enabled
    ? (setting.value.pausedAccounts ?? null)
    : null
}

export function isAccountPaused(
  pausedAccounts: PausedAccounts | null | undefined,
  provider: AutomaticAccountSwitchProvider,
  accountId: string | null | undefined
): boolean {
  return Boolean(accountId && pausedAccounts?.[provider]?.includes(accountId) === true)
}
