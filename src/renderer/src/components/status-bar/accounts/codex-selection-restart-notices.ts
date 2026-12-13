import type { CodexRateLimitAccountsState } from '../../../../../shared/agent-accounts/managed-account-types'
import {
  markLiveCodexSessionsForRestart,
  resolveCodexRestartPromptAccountLabel
} from '@/lib/agent-session/accounts/codex/codex-session-restart'
import type { RuntimeClientTarget } from '../../../../../shared/remote-runtime/host-catalog/runtime-client-target'
import type { CodexStatusRuntimeTarget } from './status-bar-runtime-targets'
import { getCodexStatusActiveId } from './status-bar-codex-accounts'

export async function updateCodexRestartNotices(
  runtimeTarget: RuntimeClientTarget,
  target: CodexStatusRuntimeTarget,
  accountState: CodexRateLimitAccountsState,
  next: CodexRateLimitAccountsState,
  requestedId: string | null
): Promise<void> {
  const previousActiveAccountId = getCodexStatusActiveId(accountState, target)
  const nextActiveAccountId = getCodexStatusActiveId(next, target)
  if (previousActiveAccountId !== nextActiveAccountId) {
    await markLiveCodexSessionsForRestart({
      previousAccountLabel: resolveCodexRestartPromptAccountLabel(
        accountState.accounts,
        previousActiveAccountId
      ),
      nextAccountLabel: resolveCodexRestartPromptAccountLabel(next.accounts, nextActiveAccountId),
      // Emails can coincide; IDs determine whether switching returns to the launch account.
      previousAccountId: previousActiveAccountId ?? null,
      nextAccountId: nextActiveAccountId ?? null,
      // Only this owner/runtime slot changed; other lanes keep their current launch accounts.
      owner: runtimeTarget,
      target,
      // Why: clearing a distro-less WSL row nulls every distro slot at once.
      clearsEveryWslDistro: target.runtime === 'wsl' && requestedId === null
    })
  }
}
