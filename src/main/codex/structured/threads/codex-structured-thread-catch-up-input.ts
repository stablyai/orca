import type { CodexSubagentExecutions } from '../background-work/codex-subagent-executions'
import type { CodexThreadItem } from '../items/codex-thread-item-identity'
import type { AgentJournalItemIdentity } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import type { StructuredAgentSessionLogger } from '../../../native-chat/agent-session-wire/host/structured-agent-session-logger'
import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { CodexHistoryHelper } from '../../history/journal-views/codex-history-helper-import'

/** What a thread's history catch-up reads, and who hears about what it found. */
export type CodexThreadCatchUpInput = {
  connection: Pick<CodexAppServerConnection, 'request'>
  threadId: string
  returnedTurns?: readonly unknown[]
  paginate?: boolean
  /** The server kept running since the chat last saw it: its running turns are still running. */
  liveTurns?: boolean
  /** A helper's thread, rebuilt as the chat's own is: its rows carry its producer linkage. */
  helper?: CodexHistoryHelper
  /** Each spawn the imported turns announce, with the thread that announced it. */
  onSpawn?: (childThreadId: string, turnId: string, item: CodexThreadItem) => void
  /** Every turn Codex's history lists for the thread (a child's inherited turns come from here). */
  onTurnIds?: (turnIds: readonly string[], starts: ReadonlyMap<string, number>) => void
  /** Subagents whose saved card still reads working (the chat's own view only). */
  onHelperCards?: (cards: {
    working: ReadonlyMap<string, string | null>
    hadHelpers: boolean
    settled: ReadonlySet<string>
  }) => void
  subagentExecutions?: CodexSubagentExecutions
  sessionId: string
  sink: StructuredAgentSessionEventSink
  signal?: AbortSignal
  assertCurrent?: () => void
  timeoutMs?: number
  logger?: StructuredAgentSessionLogger
  onReceipt?: (
    clientMessageId: string,
    providerIdentity: AgentJournalItemIdentity
  ) => void | Promise<void>
  /** Codex's history matched what the chat had: every turn known and settled, nothing rewound. */
  onHistoryUnchanged?: () => void
}
