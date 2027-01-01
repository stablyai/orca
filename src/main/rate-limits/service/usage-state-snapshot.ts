import { privateAntigravityAccountsEnabled } from '../../antigravity/accounts/agy-account-selection'
import type { ActiveReadings } from './active-readings'
import type { AntigravityUsage } from './antigravity-usage'
import type { ClaudeUsageAccount } from './claude-usage-account'
import type { CodexUsageAccount } from './codex-usage-account'
import { listInactiveUsage } from './inactive-account-readings'
import type { InactiveClaudeUsage } from './inactive-claude-usage'
import type { InactiveCodexUsage } from './inactive-codex-usage'
import { withoutExpiredMuseWeekly } from './service-muse-usage-fetch'
import { readPersistedCredentialFlags } from './service-window-lifecycle'
import type { SiblingProviders } from './sibling-providers/sibling-providers'
import type { AccountStreamUsage, UsageStatePublisher } from './usage-state-publisher'

/** Everything clients see, gathered from its owners. */
export async function readUsageState(parts: {
  readings: ActiveReadings
  publisher: UsageStatePublisher
  claude: ClaudeUsageAccount
  codex: CodexUsageAccount
  inactiveClaude: InactiveClaudeUsage
  inactiveCodex: InactiveCodexUsage
  antigravity: AntigravityUsage
  siblings: SiblingProviders
}): Promise<AccountStreamUsage> {
  const persisted = await readPersistedCredentialFlags()
  const { readings, publisher, claude, codex, inactiveClaude, inactiveCodex, siblings } = parts
  const { accounts, billing, inactive } = parts.antigravity
  inactiveClaude.prune()
  inactiveCodex.prune()
  return {
    usageRevision: publisher.deltas.revision,
    rateLimits: {
      ...readings.current,
      muse: withoutExpiredMuseWeekly(readings.current.muse),
      antigravity: billing.published(),
      ...persisted,
      opencodeGoApiKeyConfigured: siblings.openCodeGo.apiKeyConfigured,
      grokAuthConfigured: siblings.grok.authConfigured,
      cursorAuthConfigured: siblings.cursor.authConfigured,
      cursorStatusRevision: siblings.cursor.statusRevision,
      copilotAuthConfigured: siblings.copilot.authConfigured,
      claudeTarget: claude.target,
      codexTarget: codex.target,
      antigravityTarget: accounts.target,
      inactiveClaudeAccounts: listInactiveUsage(inactiveClaude.cache, inactiveClaude.fetching),
      inactiveCodexAccounts: listInactiveUsage(inactiveCodex.cache, inactiveCodex.fetching),
      antigravityAccounts: accounts.list,
      ...(privateAntigravityAccountsEnabled() ? { antigravityCliLogin: accounts.cliLogin } : {}),
      inactiveAntigravityReads: inactive.publishedReads()
    }
  }
}
