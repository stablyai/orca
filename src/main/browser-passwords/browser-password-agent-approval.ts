// @protected-copy: a language pack must not reword the saved-password approval prompt.
/**
 * Whether a caller may fill a saved login into a browser tab: the question a person answers through
 * agent-secret-approval.ts, worded for a saved login (caller, site, account).
 */
import type { AgentSecretDecision, RpcCallerIdentity } from '../agent-secrets/agent-secret-caller'

export type BrowserPasswordAgentUse = {
  caller: RpcCallerIdentity | undefined
  /** Display only: the chat the CLI says it acts for. Never used to allow anything. */
  agentSessionId: string | undefined
  /** Set only for a bot main verified by its token; the prompt names it. */
  botName?: string
  origin: string
  username: string
  entryId: string
}

export type BrowserPasswordAgentDecision = AgentSecretDecision
