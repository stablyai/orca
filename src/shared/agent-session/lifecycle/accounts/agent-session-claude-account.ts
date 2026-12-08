import type { AgentSessionRecord } from '../agent-session-record'
import { isNativeLocalLocation } from '../../../execution-host/execution-host'

/** A saved Claude account as a chat's chip names it; the client owns the copy. */
export type AgentSessionClaudeAccountName = {
  accountId: string
  email: string
  displayName?: string
}

/** The Claude account behind one folder a chat can run on or keep its history in. */
export type AgentSessionClaudeAccountRef =
  | ({ kind: 'managed' } & AgentSessionClaudeAccountName)
  // System default; `signedInAs` is the saved account whose login it holds, when one does.
  | { kind: 'system'; signedInAs?: AgentSessionClaudeAccountName }
  // A folder no saved account owns now (a removed account).
  | { kind: 'other' }

export type AgentSessionClaudeAccount =
  | {
      status: 'ok'
      /** The account the chat's next start runs on: its `--account`, else its bot's, else the
       *  host selection. */
      runsOn: AgentSessionClaudeAccountRef
      /** The account holding the chat's history; null before its first turn or with none found. */
      history: AgentSessionClaudeAccountRef | null
      /** The next send is refused as history in another Claude account. */
      mismatch: boolean
      /** The chat's `--account` or its bot pins its account, so the host selection can't move it. */
      pinned?: true
    }
  // Not a host Claude chat, or no Claude account is saved on this host.
  | { status: 'none' }

export function supportsSessionClaudeAccount(
  record: Pick<AgentSessionRecord, 'provider' | 'location'> | undefined | null
): boolean {
  return record?.provider === 'claude' && isNativeLocalLocation(record.location)
}
