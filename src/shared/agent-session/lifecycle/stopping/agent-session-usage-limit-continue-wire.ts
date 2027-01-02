import type { AntigravityChatAuthConfig } from '../../../agent-accounts/antigravity/antigravity-chat-auth-config'

/** A usage-limited chat's automatic continue, as the host publishes it on the status summary. */
export type AgentSessionUsageLimitContinue = {
  turnItemId: string
  resetsAt: number
  /** When Orca continues instead of `resetsAt`: later while the account still shows spent,
   *  earlier once the chat would continue on another account. Absent: `resetsAt`. */
  continueAt?: number
  /** Projected earliest reset among other cooling-down accounts when automatic switching is on;
   *  updates the scheduled auto-continue time without advancing manual Continue. */
  switchResetAt?: number
  /** The account the chat moved to, itself out of quota until `continueAt`; absent from older
   *  hosts and when the chat moved to an account with room; '' when that account has no name. */
  limitedAccount?: string
  /** The sign-in method `limitedAccount` names, so a client can say it in its own language; absent
   *  from older hosts and when the account has a name of its own. */
  limitedAccountMethod?: AntigravityChatAuthConfig['method']
  state: 'scheduled' | 'cancelled' | 'failed' | 'off'
}

/** The account a person picked for a limited chat, while the host sees no room on it: it is spent,
 *  or its usage can't be read. Continue still tries it. Older hosts omit this. */
export type AgentSessionUsageLimitPick = {
  turnItemId: string
  /** Absent when the account has no name. */
  account?: string
  accountMethod?: AntigravityChatAuthConfig['method']
  /** The account is known to be out of quota; absent when its usage can't be read. */
  spent?: true
  /** When Orca tries by itself; absent when it has no try planned. */
  autoAt?: number
}
