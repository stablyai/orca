import { useEffect, useState } from 'react'
import type { CodexConfigSyncStatus } from '../../../../../shared/agent-accounts/codex/codex-config-sync-types'
import type { CodexRateLimitAccountsState } from '../../../../../shared/agent-accounts/managed-account-types'
import type {
  ProviderRateLimits,
  RateLimitRuntimeTarget
} from '../../../../../shared/agent-usage/rate-limits/rate-limit-types'
import { getCodexAccountAuthWarning } from '../../../../../shared/agent-accounts/codex/codex-account-auth-warning'
import { getCodexConfigSyncWarning } from './codex/codex-config-sync-warning'
import { getProviderAccountActiveIdForView } from '../../provider-accounts/provider-account-visibility'
import { watchCodexConfigSyncStatus } from '../../../runtime/provider-accounts/codex-config-sync-observer'
import type { LocalAccountRuntime } from '../../../lib/provider-accounts/account-runtime-label'

/** Active Codex selection, sign-in warning and ~/.codex config-sync state for the shown owner. */
export function useAccountsPaneCodexStatus({
  codexAccounts,
  accountRuntime,
  isRemoteAccountScope,
  codexRateLimits,
  codexRateLimitTarget,
  codexAccountsLoaded
}: {
  codexAccounts: CodexRateLimitAccountsState
  accountRuntime: LocalAccountRuntime
  isRemoteAccountScope: boolean
  codexRateLimits: ProviderRateLimits | null
  codexRateLimitTarget: RateLimitRuntimeTarget
  codexAccountsLoaded: boolean
}) {
  const activeCodexAccountId = getProviderAccountActiveIdForView(codexAccounts, accountRuntime)
  // System identity reflects the host’s ~/.codex; per-distro WSL uses generic copy.
  const systemCodexIdentity =
    accountRuntime.runtime === 'host' ? codexAccounts.systemDefault : undefined
  // Desktop rate-limit polls cannot describe remote-owned auth warnings.
  const activeCodexAuthWarning = codexAccountsLoaded
    ? getCodexAccountAuthWarning({
        limits: isRemoteAccountScope ? null : codexRateLimits,
        target: codexRateLimitTarget,
        runtime: accountRuntime,
        activeAccountId: activeCodexAccountId,
        accountId: activeCodexAccountId,
        authKind: activeCodexAccountId === null ? systemCodexIdentity?.authKind : undefined
      })
    : null
  const activeCodexAccountUpdatedAt =
    activeCodexAccountId !== null
      ? (codexAccounts.accounts.find((account) => account.id === activeCodexAccountId)?.updatedAt ??
        null)
      : null
  const syncScopeKey =
    !isRemoteAccountScope && accountRuntime.runtime === 'host'
      ? `${activeCodexAccountId ?? ''}:${activeCodexAccountUpdatedAt ?? ''}:${codexAccountsLoaded ? '1' : '0'}`
      : null
  // An unusable ~/.codex leaves the mirror serving stale settings; surface why edits are ignored.
  const [observedConfigSync, setObservedConfigSync] = useState<{
    scopeKey: string
    status: CodexConfigSyncStatus | null
  } | null>(null)
  useEffect(() => {
    // Sync status describes local host homes; WSL/remote scopes mirror unrelated homes.
    if (syncScopeKey === null) {
      return
    }
    // Retry transient managed-home locks serially; scopeKey prevents stale results after switching accounts.
    return watchCodexConfigSyncStatus((status) =>
      setObservedConfigSync({ scopeKey: syncScopeKey, status })
    )
  }, [syncScopeKey])
  const codexConfigSync =
    syncScopeKey !== null && observedConfigSync?.scopeKey === syncScopeKey
      ? observedConfigSync.status
      : null
  const codexConfigSyncWarning = getCodexConfigSyncWarning(codexConfigSync)
  const systemCodexMissingSignIn = activeCodexAuthWarning === 'missing-sign-in'
  const systemCodexNeedsSignIn = activeCodexAccountId === null && Boolean(activeCodexAuthWarning)
  return {
    activeCodexAccountId,
    systemCodexIdentity,
    activeCodexAuthWarning,
    codexConfigSync,
    codexConfigSyncWarning,
    systemCodexMissingSignIn,
    systemCodexNeedsSignIn
  }
}
