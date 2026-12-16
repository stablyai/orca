import { useAppStoreKey } from '@/store/use-app-store-keys'
import type { ChatAccountAction } from './ProviderAccountChatButton'
import {
  getClaudeAccountSettings,
  getClaudeAccountRosterSyncKey,
  getClaudeAccountSyncKey
} from './provider-account-sync-key'
import { useHostPausedAccounts } from './use-host-paused-accounts'

export function useClaudeSwitcherState(
  chatAction: ChatAccountAction | undefined,
  activeRuntimeEnvironmentId: string | null,
  readPaused = false
) {
  const hasActiveRuntimeEnvironment = activeRuntimeEnvironmentId !== null
  const settings = useAppStoreKey('settings', (settings) => (chatAction ? null : settings))
  const ownHostName = useAppStoreKey(
    'runtimeEnvironments',
    (runtimeEnvironments) =>
      runtimeEnvironments.find((environment) => environment.id === activeRuntimeEnvironmentId)?.name
  )
  const accountSettings = useAppStoreKey('settings', (settings) =>
    hasActiveRuntimeEnvironment ? null : getClaudeAccountSettings(settings)
  )
  const claudeAccountSyncKey = useAppStoreKey('settings', (settings) =>
    chatAction
      ? hasActiveRuntimeEnvironment
        ? ''
        : getClaudeAccountRosterSyncKey(settings)
      : getClaudeAccountSyncKey(settings)
  )
  const pausedAccounts = useHostPausedAccounts(activeRuntimeEnvironmentId, readPaused)
  return {
    settings,
    ownHostName,
    accountSettings,
    claudeAccountSyncKey,
    pausedAccounts
  }
}
