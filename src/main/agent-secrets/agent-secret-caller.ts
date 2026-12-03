/**
 * The words and shapes a person's decision about an agent's use of a secret is made from. No
 * Electron here: runtime code that only describes or records a decision can import this.
 */
import type { MessageBoxOptions } from 'electron'
import type { RpcCallerIdentity } from '../runtime/rpc/callers/rpc-caller-identity'

export type AgentSecretDecision =
  | { allowed: true; via: 'touch-id' | 'dialog' | 'e2e' }
  | { allowed: false; reason: 'declined' | 'unavailable' }

export type AgentSecretPrompt = {
  /** macOS shows this after "Orca is trying to"; it must name the caller and the secret. */
  touchIdReason: string
  /** The dialog's button 1 allows; anything else declines. */
  dialog: MessageBoxOptions
}

/** Names the caller for a person deciding; the claimed chat id is shown, never trusted. */
export function describeAgentSecretCaller(
  caller: RpcCallerIdentity | undefined,
  agentSessionId: string | undefined
): string {
  switch (caller?.kind) {
    case 'local-cli':
      return agentSessionId
        ? `An agent using the Orca CLI on this computer (chat ${agentSessionId})`
        : 'An agent using the Orca CLI on this computer'
    case 'paired-device':
      return caller.agent
        ? `An agent on paired device ${caller.deviceId}`
        : `Paired device ${caller.deviceId}`
    case 'desktop':
      return 'An Orca window'
    case undefined:
      return 'An unidentified caller'
  }
}

/** "An agent ..." as the middle of a sentence. */
export function lowerFirst(text: string): string {
  return `${text.charAt(0).toLowerCase()}${text.slice(1)}`
}
