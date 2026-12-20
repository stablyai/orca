import {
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
  getClaudeProfileRouter
} from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import { claudeRoutedHomeAsync } from '../../../claude-accounts/profiles/routing/claude-profile-routed-home'
import { getStructuredAgentSessionHost } from '../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { getRepoIdFromWorktreeId } from '../../../../shared/worktree/id'
import { CLAUDE_STRUCTURED_AGENT } from '../claude-structured-agent-definition'

type ChatAccountRecord = Pick<
  AgentSessionRecord,
  'provider' | 'location' | 'claudeAccount' | 'providerHandleChain'
>

/** What a Claude chat on this desktop stores as its account: its own, or before it starts its
 *  project's default. Absent: it follows the selection. */
export function claudeChatAccount(record: ChatAccountRecord): string | undefined {
  const router = getClaudeProfileRouter()
  // Saved accounts are this desktop's own: a WSL or remote chat's account is chosen on its host.
  if (!router || record.provider !== 'claude' || !isNativeLocalLocation(record.location)) {
    return undefined
  }
  return claudeChatAccountChoice({
    account: record.claudeAccount,
    started: record.providerHandleChain.length > 0,
    projectDefault: claudeProjectAccount(getRepoIdFromWorktreeId(record.location.workspaceId))
  })
}

export function claudeChatAccountPin(record: ChatAccountRecord): ClaudeAccountPin | undefined {
  return claudeAccountPinFromStored(claudeChatAccount(record))
}

/** The account this start runs under, saved on the chat first: once it has started, nothing but
 *  its own record names its account, so a later start can never fall back to the selection. */
export async function bindClaudeChatAccount(
  record: ChatAccountRecord & Pick<AgentSessionRecord, 'sessionId'>
): Promise<ClaudeAccountPin | undefined> {
  const account = claudeChatAccount(record)
  const pin = claudeAccountPinFromStored(account)
  if (account && pin && record.claudeAccount === undefined) {
    // Refuses a removed account before the chat is bound to it.
    getClaudeProfileRouter()?.selectedProfile(pin)
    const store = getStructuredAgentSessionHost()?.deps.store
    await store?.updateRecord(record.sessionId, {
      kind: 'claude-account',
      claudeAccount: account,
      now: Date.now()
    })
  }
  return pin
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
