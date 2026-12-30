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
  const reportedIdentity =
    accountRuntime.runtime === 'host' ? codexAccounts.systemDefault : undefined
  // Older hosts report a login they could not read as 'none' beside its file; newer ones leave it out.
  const systemCodexIdentity =
    reportedIdentity?.authKind === 'none' && reportedIdentity.hasAuth ? undefined : reportedIdentity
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
  // An unusable ~/.codex leaves the mirror serving stale settings; surface why edits are ignored.
  const [codexConfigSync, setCodexConfigSync] = useState<CodexConfigSyncStatus | null>(null)
  useEffect(() => {
    // Sync status describes local host homes; WSL/remote scopes mirror unrelated homes.
    if (isRemoteAccountScope || accountRuntime.runtime !== 'host') {
      setCodexConfigSync(null)
      return
    }
    // Retry transient managed-home locks serially; lock release changes no effect dependency and overlapping polls could apply stale results.
    return watchCodexConfigSyncStatus(setCodexConfigSync)
    // Selection changes choose a different mirrored home; refetch rather than describe the previous account.
  }, [isRemoteAccountScope, accountRuntime.runtime, activeCodexAccountId, codexAccountsLoaded])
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
