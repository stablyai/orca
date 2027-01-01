import type { CodexAppServerConnection } from '../../app-server/codex-app-server-connection-types'
import type { AgentJournalTurnLifecycle } from '#shared/agent-session/journal/agent-journal-turn-lifecycle'
import type { AgentJournalPosition } from '#shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHistoryJournal } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import type { AgentJournalCursor } from '#shared/agent-session/journal/agent-session-journal-identity'
import {
  captureHistoryCatchUpView,
  type HistoryCatchUpJournalView
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'

export type CodexHistoryJournalView = {
  epoch: string
  limited?: string
  runningTools?: Set<string>
  snapshots?: string[]
  helperQueue?: string[][]
  workingRuns?: ReadonlyMap<string, string>
  retryAfter?: number
  nativePromptKeys: ReadonlySet<string>
  physicalCursor?: AgentJournalCursor
  unresolvedIds?: ReadonlySet<string>
  /** Provider turns represented by saved rows or native receipts. */
  known: ReadonlySet<string>
  /** Prior lineage thread that originally saved a turn, when it differs from the current head. */
  turnThreads?: ReadonlyMap<string, string>
  terminal?: ReadonlySet<string>
  spawns?: ReadonlyMap<string, NonNullable<AgentJournalTurnLifecycle['codexSpawnedHelpers']>>
  assistants?: ReadonlySet<string>
  replySlots?: ReadonlyMap<string, number>
  /** Turns with a tool row still saved as running: a later read may hold its end (a background
   *  command that finished while no app watched), so they are read again. */
  openTools?: ReadonlySet<string>
  /** Latest represented turn by journal position, including within a batch. */
  latest: string | null
  latestPosition: AgentJournalPosition | null
  hasRows: boolean
  /** Proven transcript origin, independent of subsequently imported provider identities. */
  importedAt: number | null
  /** The newest turn, when the rollout import captured its start but no end. */
  unfinishedImport?: string
  covered?: ReadonlySet<string>
  /** Settled turns are told by Codex's order, not the journal's (a helper's rows are in arrival order). */
  newestOpen?: boolean
  origin?: unknown
  unresolvedOrigin: boolean
  /** Subagents whose saved card still reads working, by their parent (null: the chat's agent). */
  workingHelpers?: ReadonlyMap<string, string | null>
  /** The chat ever ran a subagent (a saved card in any state). */
  hadHelpers?: boolean
  /** Subagents whose saved card reads settled. */
  settledHelpers?: ReadonlySet<string>
  endedOutside?: boolean
}

/** `helper`: the view of one helper's thread, from the rows it produced. `helperCards`: also
 *  collect the chat's subagent cards (for its helpers' rebuild). */
export async function readCodexHistoryJournalView(
  journal: StructuredAgentSessionHistoryJournal,
  threadId: string,
  signal: AbortSignal,
  helper = false,
  helperCards = false,
  savedSpawns = false,
  workingHelpers?: ReadonlyMap<string, string | null>,
  {
    relay,
    lineageThreadIds
  }: { relay?: CodexAppServerConnection['relay']; lineageThreadIds?: readonly string[] } = {}
): Promise<CodexHistoryJournalView & HistoryCatchUpJournalView> {
  const query = {
    threadId,
    ...(lineageThreadIds?.length ? { lineageThreadIds } : {}),
    helper,
    helperCards,
    savedSpawns,
    workingHelpers
  }
  return captureHistoryCatchUpView(
    journal,
    async () => {
      const view = await journal.reads.codexHistory(query, signal)
      const held = relay?.heldByOther
      const conflict =
        held &&
        (view.workingHelpers?.keys().some(held) ||
          view.helperQueue?.some((chain) => chain.some(held)))
      return conflict && relay.heldThreads
        ? journal.reads.codexHistory({ ...query, blocked: relay.heldThreads() }, signal)
        : view
    },
    signal,
    helperCards || workingHelpers !== undefined ? { keepOrder: true } : undefined
  )
}
