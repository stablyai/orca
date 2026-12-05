import type { ResolvedLaunchAccount } from '../../../../shared/agent-accounts/launch-account-ref'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
import { prepareClaudeLaunchAccount, withClaudeLaunchAccountPin } from './claude-launch-account'

export type ClaudeAccountRequestDeps = {
  /** The account this session should launch under instead of the host's selection, as a bot's or
   *  automation's own account (or a plugin) names it; null or absent follows the selection. */
  resolveRequestedAccount?: (record: AgentSessionRecord) => Promise<ResolvedLaunchAccount | null>
}

/** Asks for the requested account once (only a router can honour one), so the version probe and the
 *  spawn pin the same account. */
export async function requestedClaudeAccount(
  router: ClaudeProfileRouter | undefined,
  recordHome: string,
  record: AgentSessionRecord,
  deps: ClaudeAccountRequestDeps
) {
  const requested = router ? ((await deps.resolveRequestedAccount?.(record)) ?? null) : null
  return {
    pin: (env: Record<string, string>) =>
      withClaudeLaunchAccountPin(router, env, recordHome, requested),
    prepare: (env: Record<string, string>) =>
      prepareClaudeLaunchAccount(router, env, recordHome, requested)
  }
}
