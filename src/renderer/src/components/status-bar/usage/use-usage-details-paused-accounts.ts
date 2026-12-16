import { useEffect } from 'react'
import { useAppStoreKeyWhen } from '@/store/use-app-store-keys'
import { onAutomaticAccountSwitchChanged } from '@/runtime/rpc/subscriptions/runtime-client-events'
import { toRuntimeExecutionHostId } from '../../../../../shared/execution-host/execution-host'
import {
  hostAcceptsSettingWrite,
  readHostOwnedSetting,
  type AutomaticAccountSwitchProvider
} from '../../../../../shared/settings/host-owned-settings'
import type { PausedAccounts } from '../../../../../shared/settings/paused-accounts'
import type { UsageDetailsAgentSection } from './usage-details-model'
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

/** Paused account IDs for the Usage details owner while automatic switching is on, or null when off/closed. */
export function useUsageDetailsPausedAccounts(
  environmentId: string | null,
  enabled: boolean
): PausedAccounts | null {
  const remoteOwner = enabled ? environmentId : null
  const localPaused = useAppStoreKeyWhen(
    enabled && !environmentId,
    'settings',
    (settings) =>
      settings?.automaticAccountSwitching === true
        ? (settings.pausedAccounts ?? EMPTY_PAUSED_ACCOUNTS)
        : null,
    null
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

export function isUsageAccountPaused(
  pausedAccounts: PausedAccounts | null | undefined,
  provider: AutomaticAccountSwitchProvider,
  accountId: string | null | undefined,
  hostRuntime = true
): boolean {
  return Boolean(
    hostRuntime &&
    accountId &&
    accountId !== 'system' &&
    pausedAccounts?.[provider]?.includes(accountId) === true
  )
}

export function applyPausedAccountsToSections(
  sections: UsageDetailsAgentSection[],
  pausedAccounts: PausedAccounts | null | undefined,
  hostRuntime: Partial<Record<AutomaticAccountSwitchProvider, boolean>>
): UsageDetailsAgentSection[] {
  if (!pausedAccounts) {
    return sections
  }
  return sections.map((section) => {
    const provider = section.provider
    if (provider !== 'codex' && provider !== 'claude' && provider !== 'antigravity') {
      return section
    }
    if (!hostRuntime[provider] || !pausedAccounts[provider]?.length) {
      return section
    }
    return {
      ...section,
      accounts: section.accounts.map((account) =>
        isUsageAccountPaused(pausedAccounts, provider, account.id)
          ? { ...account, paused: true }
          : account
      )
    }
  })
}
