// `--account`: one launch of Claude on a chosen saved account, whatever the host selection or a
// bot's pin says. It never falls back: a launch that cannot run on that account is refused.
import type { AgentLaunchMode } from '#shared/agent-launch/contracts/agent-launch-intent'
import { parsePaneKey } from '#shared/workspace-layout/stable-pane-id'
import { getClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-installed-router'
import { pinnedClaudeAccountState } from '../claude-accounts/profiles/routing/claude-profile-pinned-launch'
import type { ClaudeProfileRouter } from '../claude-accounts/profiles/routing/claude-profile-router'
import { botShareScopeOf } from '../bots/team-share/bot-share-chats'
import type { RpcContext } from '../runtime/rpc/core'
import { OrchestrationError } from '../runtime/orchestration/orchestration-error'

export const CLAUDE_LAUNCH_ACCOUNT_AGENT_REFUSAL =
  '--account picks a saved Claude account, so it works only with --agent claude.'

export const CLAUDE_LAUNCH_ACCOUNT_TERMINAL_REFUSAL =
  '--account starts Claude as a chat, and this launch would start a terminal, which follows the host account selection instead. Start it as a chat (--surface chat where the command offers it, or Chat for Claude in Settings), or omit --account.'

/** A teammate the bot is shared with never picks which of the owner's accounts pays. */
export function assertClaudeLaunchAccountCaller(
  accountId: string | undefined,
  context: Pick<RpcContext, 'callerScope'>
): void {
  if (accountId && botShareScopeOf(context)) {
    throw new OrchestrationError(
      'invalid_argument',
      "Only the bot's owner starts Claude on a chosen account. Omit --account."
    )
  }
}

/** A new chat's caller-minted id and tab, and its chosen account, as the structured create takes them. */
export function structuredSessionCreateIdentity(intent: {
  sessionId?: string
  paneKey?: string
  claudeAccountId?: string
}): { sessionId?: string; tabId?: string; claudeAccountId?: string } {
  const reservedTabId = intent.paneKey ? parsePaneKey(intent.paneKey)?.tabId : undefined
  return {
    ...(intent.sessionId ? { sessionId: intent.sessionId } : {}),
    ...(reservedTabId ? { tabId: reservedTabId } : {}),
    ...(intent.claudeAccountId ? { claudeAccountId: intent.claudeAccountId } : {})
  }
}

/** The parts of a launch `--account` constrains, checked before anything is created. */
export function assertClaudeLaunchAccountAdmissible(
  intent: { agent: string; claudeAccountId?: string },
  mode: AgentLaunchMode
): void {
  if (!intent.claudeAccountId) {
    return
  }
  if (intent.agent !== 'claude') {
    throw new OrchestrationError('invalid_argument', CLAUDE_LAUNCH_ACCOUNT_AGENT_REFUSAL)
  }
  if (mode === 'terminal') {
    throw new OrchestrationError('capability_unsupported', CLAUDE_LAUNCH_ACCOUNT_TERMINAL_REFUSAL)
  }
}

/** Refuses an account this host has no saved login for, or one that is signed out. */
export function assertClaudeLaunchAccountUsable(
  accountId: string,
  router: Pick<
    ClaudeProfileRouter,
    'savedAccount' | 'savedAccounts' | 'accountLogin'
  > | null = getClaudeProfileRouter() ?? null
): void {
  if (!router) {
    throw new OrchestrationError(
      'capability_unsupported',
      'This Orca host does not manage Claude accounts, so it cannot start Claude on a chosen account. Omit --account.'
    )
  }
  const state = pinnedClaudeAccountState(router, accountId)
  if (state === 'missing') {
    throw new OrchestrationError(
      'invalid_argument',
      `No saved Claude account on this computer has id "${accountId}". Run \`orca account list --agent claude\`.`
    )
  }
  if (state === 'signedOut') {
    throw new OrchestrationError(
      'invalid_argument',
      `Claude account "${accountId}" is signed out or has no sign-in of its own; a System default sign-in does not count. Sign in to it separately in Settings → Accounts, or pick another account. Orca does not start it on a different account.`
    )
  }
}
