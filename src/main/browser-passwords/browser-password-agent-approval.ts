/**
 * Whether a caller may fill a saved login into a browser tab: the question a person answers through
 * agent-secret-approval.ts, worded for a saved login (caller, site, account).
 */
import type { MessageBoxOptions } from 'electron'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'
import { decideAgentSecretUse } from '../agent-secrets/agent-secret-approval'
import {
  describeAgentSecretCaller,
  lowerFirst,
  type AgentSecretDecision
} from '../agent-secrets/agent-secret-caller'

export type BrowserPasswordAgentUse = {
  caller: RpcCallerIdentity | undefined
  /** Display only: the chat the CLI says it acts for. Never used to allow anything. */
  agentSessionId: string | undefined
  origin: string
  username: string
  entryId: string
}

export type BrowserPasswordAgentDecision = AgentSecretDecision

export const describeBrowserPasswordAgentCaller = describeAgentSecretCaller

export function browserPasswordAgentDialogOptions(use: BrowserPasswordAgentUse): MessageBoxOptions {
  return {
    type: 'warning',
    buttons: ['Cancel', 'Allow'],
    defaultId: 0,
    cancelId: 0,
    noLink: true,
    title: 'Use a saved password?',
    message: 'Allow sign-in with a saved password?',
    detail: [
      `Who: ${describeAgentSecretCaller(use.caller, use.agentSessionId)}`,
      `Site: ${use.origin}`,
      `Account: ${use.username || '(no username)'}`,
      '',
      'Orca fills the password into that browser tab. The agent never sees it.'
    ].join('\n')
  }
}

/** Asks a person whether this caller may use this saved login now. One question at a time. */
export function decideBrowserPasswordAgentUse(
  use: BrowserPasswordAgentUse
): Promise<BrowserPasswordAgentDecision> {
  const who = describeAgentSecretCaller(use.caller, use.agentSessionId)
  return decideAgentSecretUse({
    touchIdReason: `let ${lowerFirst(who)} sign in to ${use.origin} as ${use.username || 'a saved account'}`,
    dialog: browserPasswordAgentDialogOptions(use)
  })
}
