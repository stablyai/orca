import {
  agentSessionAccountHome,
  agentSessionAccountHomesEqual
} from '#shared/agent-session/lifecycle/accounts/agent-session-account-home'
import {
  acquiredAgentSessionAccount,
  type ClaudeAccountRecipe
} from '#shared/agent-session/lifecycle/accounts/agent-session-acquired-account'
import { CLAUDE_STRUCTURED_AGENT } from '../../../../../claude/structured/claude-structured-agent-definition'
import type { SessionAccountUsageReader } from './structured-agent-session-account-usage'

/** The account the chat's live Claude process started under, when a launch now would use another. */
export async function claudeRunningAccountElsewhere({
  host,
  record: { sessionId }
}: Pick<Parameters<SessionAccountUsageReader>[0], 'host' | 'record'>): Promise<
  { account: ClaudeAccountRecipe; stillRuns: () => boolean } | undefined
> {
  const liveReceipt = () => {
    const record = host.deps.store.getRecord(sessionId)
    // A stopped chat keeps its last receipt.
    return record?.lease.claimStatus === 'live' ? acquiredAgentSessionAccount(record) : null
  }
  const record = host.deps.store.getRecord(sessionId)
  const receipt = liveReceipt()
  if (!record || !receipt) {
    return undefined
  }
  const next = await host.deps.launchAccountHome?.(record, 'identity').catch(() => null)
  // Homes, not ids: a saved account can launch through a matching System default login.
  if (
    !next ||
    agentSessionAccountHomesEqual(
      agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, receipt.recipe.home),
      next
    )
  ) {
    return undefined
  }
  return {
    account: receipt.recipe,
    stillRuns: () => liveReceipt()?.spawnToken === receipt.spawnToken
  }
}
