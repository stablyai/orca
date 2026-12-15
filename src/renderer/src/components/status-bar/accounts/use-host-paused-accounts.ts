import { useEffect, useState } from 'react'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { onAutomaticAccountSwitchChanged } from '@/runtime/rpc/subscriptions/runtime-client-events'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  type AutomaticAccountSwitchProvider
} from '../../../../../shared/settings/host-owned-settings'
import type { PausedAccounts } from '../../../../../shared/settings/paused-accounts'
import type { GlobalSettings } from '../../../../../shared/settings/global-settings-types'
import {
  useServerSettingValue,
  type HostSetting,
  type HostSettingsReply
} from '../../settings/host-scope/use-host-setting'

const EMPTY_PAUSED_ACCOUNTS: PausedAccounts = {}

type HostPausedState = {
  enabled: boolean
  pausedAccounts?: PausedAccounts
}

const readLocalPaused = (settings: GlobalSettings | null): PausedAccounts | null =>
  settings?.automaticAccountSwitching === true
    ? (settings.pausedAccounts ?? EMPTY_PAUSED_ACCOUNTS)
    : null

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
  const localPaused = useAppStoreKeyWhen(
    enabled && !environmentId,
    'settings',
    readLocalPaused,
    null
  )
  const { setting, retry } = useServerSettingValue({
    environmentId: remoteOwner,
    read: readPausedState,
    updateFailedMessage: ''
  })
  // Why: the shared reader keeps the last reply across closes, so each open waits for its own read.
  const [opened, setOpened] = useState<{
    owner: string | null
    stale: HostSetting<HostPausedState> | null
  }>({ owner: null, stale: null })
  if (opened.owner !== remoteOwner) {
    setOpened({ owner: remoteOwner, stale: remoteOwner ? setting : null })
  }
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
  const fresh = opened.owner === remoteOwner && setting !== opened.stale
  return fresh && setting.state === 'ready' && setting.value.enabled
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
