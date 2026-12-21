import {
  CLAUDE_CHAT_ACCOUNT_SYSTEM,
  claudeAccountLoginKey,
  claudeAccountPinFromStored,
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

/** The account a Claude chat on this desktop runs under: its own, or before it starts its
 *  project's default. Absent: it follows the selection. */
export function claudeChatAccount(record: ChatAccountRecord): string | undefined {
  const router = getClaudeProfileRouter()
  // Saved accounts are this desktop's own: a WSL or remote chat's account is chosen on its host.
  if (!router || record.provider !== 'claude' || !isNativeLocalLocation(record.location)) {
    return undefined
  }
  // A fork runs on its source's account until its own first start saves it; the source may
  // itself be a fork that has not started.
  let own: ChatAccountRecord = record
  const seen = new Set<string>()
  while (own.claudeAccount === undefined && own.forkedFrom && !seen.has(own.forkedFrom.sessionId)) {
    seen.add(own.forkedFrom.sessionId)
    const source = getStructuredAgentSessionHost()?.deps.store.getRecord(own.forkedFrom.sessionId)
    if (!source) {
      break
    }
    own = source
  }
  return claudeChatAccountChoice({
    account: own.claudeAccount,
    login: own.claudeAccountLogin,
    // A cleared chat has no handle yet is not new, and a fork never takes the project default.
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

/** Saves the account a first start is about to run under: once a chat has started, nothing but
 *  its own record names its account, so a later start can never fall back to the selection.
 *  Called once the launch is prepared, so a start that failed earlier binds nothing. */
export async function bindClaudeChatAccount(
  record: Pick<AgentSessionRecord, 'sessionId' | 'claudeAccount'>,
  pin: ClaudeAccountPin | undefined
): Promise<void> {
  if (!pin || record.claudeAccount !== undefined) {
    return
  }
  const saved = claudeSavedHostAccounts().find((account) => account.id === pin.accountId)
  await getStructuredAgentSessionHost()?.deps.store.updateRecord(record.sessionId, {
    kind: 'claude-account',
    claudeAccount: pin.accountId ?? CLAUDE_CHAT_ACCOUNT_SYSTEM,
    ...(saved ? { claudeAccountLogin: claudeAccountLoginKey(saved) } : {}),
    now: Date.now()
  })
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
