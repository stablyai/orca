import { toast } from 'sonner'
import { translate } from '@/i18n/i18n'
import {
  getProviderAccountActiveIdForView,
  type ProviderAccountRuntimeView
} from '../../provider-accounts/provider-account-visibility'
import { resolveCodexRestartPromptAccountLabel } from '@/lib/agent-session/accounts/codex/codex-session-restart'
import type {
  ClaudeRateLimitAccountsState,
  CodexRateLimitAccountsState
} from '../../../../../shared/agent-accounts/managed-account-types'
import { getClaudeAccountLabel } from '@/lib/provider-accounts/claude-account-label'

/** Confirms selecting the account every lane already used; a real switch has its own notice. */
function announce<T extends ClaudeRateLimitAccountsState | CodexRateLimitAccountsState>(
  action: string,
  before: T,
  next: T,
  lanes: readonly ProviderAccountRuntimeView[],
  label: (accountId: string | null) => string
): void {
  const unchanged = lanes.every((lane) => {
    const activeId = getProviderAccountActiveIdForView(next, lane)
    return (
      action === `select:${activeId ?? 'system'}` &&
      activeId === getProviderAccountActiveIdForView(before, lane)
    )
  })
  // System default without a distro clears every distro, and a mix of accounts there also reads as null.
  const clearedDistros =
    action === 'select:system' &&
    lanes.some((lane) => lane.runtime === 'wsl' && !lane.wslDistro) &&
    Object.values(before.activeAccountIdsByRuntime?.wsl ?? {}).some(Boolean)
  if (!unchanged || clearedDistros) {
    return
  }
  const account = label(action === 'select:system' ? null : action.slice('select:'.length))
  toast.success(
    translate('accounts.directory.activeAgain', '{{account}} set as active again', { account })
  )
}

export function announceClaudeSetActiveAgain(
  action: string,
  before: ClaudeRateLimitAccountsState,
  next: ClaudeRateLimitAccountsState,
  lane: ProviderAccountRuntimeView
): void {
  announce(action, before, next, [lane], (id) => getClaudeAccountLabel(next, id))
}

export function announceCodexSetActiveAgain(
  action: string,
  before: CodexRateLimitAccountsState,
  next: CodexRateLimitAccountsState,
  lanes: readonly ProviderAccountRuntimeView[]
): void {
  announce(action, before, next, lanes, (id) =>
    resolveCodexRestartPromptAccountLabel(next.accounts, id)
  )
}
