import {
  CLAUDE_CHAT_ACCOUNT_SYSTEM,
  claudeAccountLoginKey,
  claudeAccountPinFromStored,
  claudeChatAccountFollowsLogin,
  claudeChatAccountChoice,
  type ClaudeAccountPin
} from '../../../../shared/agent-accounts/claude/claude-chat-account'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  agentSessionAccountHome,
  type AgentSessionAccountHome
} from '../../../../shared/agent-session/lifecycle/accounts/agent-session-account-home'
import { isNativeLocalLocation } from '../../../../shared/execution-host/execution-host'
import {
  claudeProjectAccount,
  claudeSavedHostAccounts,
  getClaudeProfileRouter
} from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeRoutedHomeAsync } from '../../../claude-accounts/profiles/routing/claude-profile-routed-home'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { CLAUDE_STRUCTURED_AGENT } from '../claude-structured-agent-definition'

type ChatAccountRecord = Pick<
  AgentSessionRecord,
  | 'provider'
  | 'location'
  | 'claudeAccount'
  | 'claudeAccountLogin'
  | 'providerHandleChain'
  | 'providerContextBoundary'
  | 'forkedFrom'
>

/** The record naming a chat's account: its own, else the nearest chat it was forked from, so
 *  a fork that has not started shares its source's account and that account's recovery. */
function accountRecord(record: ChatAccountRecord): ChatAccountRecord {
  const store = getStructuredAgentSessionHost()?.deps.store
  const seen = new Set<string>()
  let named = record
  while (named.claudeAccount === undefined && named.forkedFrom) {
    const { sessionId } = named.forkedFrom
    const source = !seen.has(sessionId) && store?.getRecord(sessionId)
    if (!source) {
      break
    }
    seen.add(sessionId)
    named = source
  }
  return named
}

/** The account a Claude chat on this desktop runs under: its own, or before it starts its
 *  project's default. Absent: it follows the selection. */
export function claudeChatAccount(record: ChatAccountRecord): string | undefined {
  const router = getClaudeProfileRouter()
  // Saved accounts are this desktop's own: a WSL or remote chat's account is chosen on its host.
  if (!router || record.provider !== 'claude' || !isNativeLocalLocation(record.location)) {
    return undefined
  }
  const named = accountRecord(record)
  return claudeChatAccountChoice({
    account: named.claudeAccount,
    login: named.claudeAccountLogin,
    // A cleared chat has no handle yet is not new. A fork runs as its source does and never
    // takes the project default.
    started:
      record.providerHandleChain.length > 0 ||
      record.providerContextBoundary !== undefined ||
      record.forkedFrom !== undefined,
    projectDefault: claudeProjectAccount(getRepoIdFromWorktreeId(record.location.workspaceId)),
    saved: claudeSavedHostAccounts()
  })
}

export function claudeChatAccountPin(record: ChatAccountRecord): ClaudeAccountPin | undefined {
  return claudeAccountPinFromStored(claudeChatAccount(record))
}

/** Saves the account a start is about to run under: once a chat has started, nothing but its
 *  own record names its account, so a later start can never fall back to the selection. The
 *  record keeps its first account and follows only that account's login (see the command). */
export async function bindClaudeChatAccount(
  record: Pick<AgentSessionRecord, 'sessionId' | 'claudeAccount' | 'claudeAccountLogin'>,
  pin: ClaudeAccountPin | undefined
): Promise<void> {
  const saved = claudeSavedHostAccounts().find((account) => account.id === pin?.accountId)
  if (!pin) {
    return
  }
  const next = {
    claudeAccount: pin.accountId ?? CLAUDE_CHAT_ACCOUNT_SYSTEM,
    ...(saved ? { claudeAccountLogin: claudeAccountLoginKey(saved) } : {})
  }
  if (record.claudeAccount !== undefined && !claudeChatAccountFollowsLogin(record, next)) {
    return
  }
  const store = getStructuredAgentSessionHost()?.deps.store
  await store?.updateRecord(record.sessionId, { kind: 'claude-account', ...next, now: Date.now() })
}

/** The home a chat bound to an account launches under; null for one following the selection. */
export async function claudeChatAccountHome(
  record: ChatAccountRecord,
  purpose: 'read' | 'identity'
): Promise<AgentSessionAccountHome | null> {
  const router = getClaudeProfileRouter()
  const pin = claudeChatAccountPin(record)
  if (!router || !pin) {
    return null
  }
  const home = await claudeRoutedHomeAsync(
    router,
    purpose === 'identity' ? 'identity' : 'checked',
    pin
  )
  return agentSessionAccountHome(CLAUDE_STRUCTURED_AGENT, home ?? router.systemDefaultHome())
}
