import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '#shared/agent-accounts/host-system-default-usage'
import { resolveRuntimeSelection } from '#shared/agent-accounts/runtime-selection'
import { hostUsageReferenceTime } from './host-usage-snapshot'

// Match the host's inactive read debounce.
const RECENT_CLAUDE_READ_MS = 60_000

/** Older broad refreshes already fetched saved Claude. Only request the missing work. */
export function needsSavedClaudeRefresh(
  snapshot: ProviderAccountsSnapshot,
  now = Date.now()
): boolean {
  const { claude: roster, rateLimits } = snapshot
  if (!rateLimits || !roster || snapshot.failedProviders?.includes('claude')) {
    return false
  }
  const active = rateLimits.claude
  // An explicit provider request would override the host's disabled meter.
  if (
    active?.status === 'unavailable' &&
    active.updatedAt === 0 &&
    !active.error &&
    !active.usageMetadata
  ) {
    return false
  }
  const target = rateLimits.claudeTarget ?? { runtime: 'host', wslDistro: null }
  const selection = roster.activeAccountIdsByRuntime ?? { host: roster.activeAccountId, wsl: {} }
  const shown = resolveRuntimeSelection(selection, target)
  // Match resolveInactiveClaudeAccounts: an unpinned WSL poll excludes no saved login.
  const shownId =
    shown.kind === 'selected' && (target.runtime === 'host' || target.wslDistro)
      ? shown.accountId
      : null
  const cached = new Map(
    (rateLimits.inactiveClaudeAccounts ?? []).map((entry) => [entry.accountId, entry])
  )
  const observedAt = hostUsageReferenceTime(
    Math.max(active?.updatedAt ?? 0, rateLimits.codex?.updatedAt ?? 0),
    now
  )
  const needsRead = (id: string): boolean => {
    const entry = cached.get(id)
    const reading = entry?.rateLimits
    if (
      entry?.isFetching ||
      reading?.status === 'fetching' ||
      (reading?.usageMetadata?.retryAtMs ?? 0) > observedAt
    ) {
      return false
    }
    return !reading?.updatedAt || observedAt - reading.updatedAt >= RECENT_CLAUDE_READ_MS
  }
  // Windows System default has its own cache key even when the live distro uses its default.
  const system = HOST_SYSTEM_DEFAULT_USAGE_IDS.claude
  const needsSystem =
    target.runtime === 'wsl' || (shownId && (roster.systemDefaultEmail || cached.has(system)))
  return (
    roster.accounts.some(
      (account) =>
        account.id !== shownId &&
        !account.needsSignIn &&
        !account.mismatchedLogin &&
        needsRead(account.id)
    ) || Boolean(needsSystem && !roster.systemDefaultNeedsSignIn && needsRead(system))
  )
}
