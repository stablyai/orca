// Which saved account a child launched on, for an agent whose saved accounts swap one login inside
// one home, so the home alone can't tell them apart.

import type { StructuredAgentSessionGoneRun } from '../host/structured-agent-session-conversation-open'
import type { StructuredAgentSessionExternalHistoryAdvanceInput } from '../host/structured-agent-session-idle-child-history-refresh'
import type { StructuredAgentSessionAdapterContextReport } from './structured-agent-session-adapter-context-report'
import type { StructuredAgentSessionAdapterPermission } from './structured-agent-session-adapter-permission'
import type { StructuredAgentSessionAdapterStop } from './structured-agent-session-adapter-stop'

export type StructuredAgentSessionAdapterAccount = {
  /** The account key a start of this session would record now; a running child whose
   *  `accountKey` differs launched on another account. Null when the agent has none. */
  launchAccountKey?(sessionId: string): string | null
  /** Whether a running child's auth was retired and should recycle once idle (including same-account retirement). */
  launchAuthRetired?(sessionId: string): boolean
  /** Whether the child's auth config/credentials were replaced, counting as an account switch for keyless launches. */
  launchAuthSwitched?(sessionId: string): boolean
  /** Reconciles an at-rest journal with external provider transcript changes on disk (no child). */
  reconcileAtRestHistory?(input: StructuredAgentSessionGoneRun): Promise<void>
  /** Read-only proof that external transcript history advanced past an idle child's last commit. */
  proveExternalHistoryAdvance?(
    input: StructuredAgentSessionExternalHistoryAdvanceInput
  ): Promise<((signal?: AbortSignal) => Promise<boolean>) | undefined>
  /** Drops what reconciling cached for a closed chat. */
  forgetAtRestHistory?(sessionId: string): void
  /** The title the provider itself saved for a running session; null when it has none. */
  readOwnTitle?(sessionId: string): Promise<string | null>
}

/** How a provider stops, changes the permission mode of, names the account of, and reads the context
 *  report of its children. */
export type StructuredAgentSessionAdapterControls = StructuredAgentSessionAdapterStop &
  StructuredAgentSessionAdapterPermission &
  StructuredAgentSessionAdapterAccount &
  StructuredAgentSessionAdapterContextReport
