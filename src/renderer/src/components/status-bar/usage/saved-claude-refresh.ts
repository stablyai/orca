import type { ProviderAccountsSnapshot } from '@/runtime/provider-accounts/observations/runtime-provider-accounts-client'
import { HOST_SYSTEM_DEFAULT_USAGE_IDS } from '../../../../../shared/agent-accounts/host-system-default-usage'
import { hostUsageReferenceTime } from './host-usage-snapshot'

// Match the host's inactive read debounce.
const RECENT_CLAUDE_READ_MS = 60_000

/** Older broad refreshes already fetched saved Claude. Only request the missing work. */
export function needsSavedClaudeRefresh(
  snapshot: ProviderAccountsSnapshot,
  now = Date.now()
): boolean {
  const { claude: roster, rateLimits } = snapshot
  if (!rateLimits || !roster?.accounts.length || snapshot.failedProviders?.includes('claude')) {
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
  const selection = roster.activeAccountIdsByRuntime
  const host = selection ? selection.host : roster.activeAccountId
  const selected = new Set([host, ...Object.values(selection?.wsl ?? {})])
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
  // The host also reads its system login while a managed account is selected.
  const system = HOST_SYSTEM_DEFAULT_USAGE_IDS.claude
  return (
    roster.accounts.some(
      (account) =>
        !selected.has(account.id) &&
        !account.needsSignIn &&
        !account.mismatchedLogin &&
        needsRead(account.id)
    ) || Boolean(host && (roster.systemDefaultEmail || cached.has(system)) && needsRead(system))
  )
}
