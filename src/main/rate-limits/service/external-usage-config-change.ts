import { localAccountRuntimeTargetKey } from '#shared/agent-accounts/local-account-runtime'
import type { ProviderRateLimits } from '#shared/agent-usage/rate-limits/rate-limit-types'
import { isExternalUsageReading } from '../providers/external/external-usage-types'
import type { AntigravityUsage } from './antigravity-usage'
import type { ClaudeUsageAccount } from './claude-usage-account'
import type { ExternalUsageService } from './external-usage-service'
import type { InactiveClaudeUsage } from './inactive-claude-usage'
import type { InactiveCodexUsage } from './inactive-codex-usage'
import type { UsagePolling } from './usage-polling'

type ExternalUsageConfigChangeParts = {
  externalUsage: ExternalUsageService
  claude: ClaudeUsageAccount
  inactiveClaude: InactiveClaudeUsage
  inactiveCodex: InactiveCodexUsage
  antigravity: AntigravityUsage
  polling: UsagePolling
  push: () => void
}

/**
 * Re-reads each provider whose saved source changed, first dropping readings taken from the old source.
 * @example applyExternalUsageConfigChange(rateLimitServiceParts)
 */
export function applyExternalUsageConfigChange(parts: ExternalUsageConfigChangeParts): void {
  const { externalUsage, inactiveClaude, inactiveCodex, antigravity } = parts
  const changed = externalUsage.takeChangedProviders()
  if (changed.size === 0) {
    return
  }
  if (changed.has('claude')) {
    parts.claude.abortReads()
    inactiveClaude.discardRunningReads()
    dropReadingsFromOtherSource(inactiveClaude.cache, (id) =>
      externalUsage.isExternal('claude', id)
    )
    void inactiveClaude.fetch(false, true)
  }
  if (changed.has('codex')) {
    inactiveCodex.discardRunningReads()
    dropReadingsFromOtherSource(inactiveCodex.cache, (id) => externalUsage.isExternal('codex', id))
    void inactiveCodex.fetch(true)
  }
  if (changed.has('antigravity')) {
    externalUsage.antigravity.clear()
    // Re-merging without old output removes stale external rows before the new command answers.
    antigravity.accounts.publish(
      antigravity.accounts.list,
      localAccountRuntimeTargetKey(antigravity.accounts.target)
    )
    void antigravity.inactive.fetch(true)
  }
  parts.push()
  void parts.polling.fetchAll({ force: true })
}

function dropReadingsFromOtherSource(
  cache: Map<string, ProviderRateLimits>,
  isExternal: (accountId: string) => boolean
): void {
  for (const [accountId, reading] of cache) {
    if (isExternalUsageReading(reading) !== isExternal(accountId)) {
      cache.delete(accountId)
    }
  }
}
