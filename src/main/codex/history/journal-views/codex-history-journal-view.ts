import type {
  AgentJournalPosition,
  AgentJournalTurnLifecycle
} from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { StructuredAgentSessionHistoryJournal } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-journal-views'
import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import {
  captureHistoryCatchUpView,
  type HistoryCatchUpJournalView
} from '../../../native-chat/agent-session-wire/acquisition/structured-agent-session-history-catch-up'

export type CodexHistoryJournalView = {
  epoch: string
  limited?: string
  nativePromptKeys: ReadonlySet<string>
  physicalCursor?: AgentJournalCursor
  unresolvedIds?: ReadonlySet<string>
  /** Provider turns represented by saved rows or native receipts. */
  known: ReadonlySet<string>
  terminal?: ReadonlySet<string>
  spawns?: ReadonlyMap<string, NonNullable<AgentJournalTurnLifecycle['codexSpawnedHelpers']>>
  assistants?: ReadonlySet<string>
  /** Turns with a tool row still saved as running: a later read may hold its end (a background
   *  command that finished while no app watched), so they are read again. */
  openTools?: ReadonlySet<string>
  /** Latest represented turn by journal position, including within a batch. */
  latest: string | null
  latestPosition: AgentJournalPosition | null
  hasRows: boolean
  /** Proven transcript origin, independent of subsequently imported provider identities. */
  importedAt: number | null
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
  workingHelpers?: ReadonlyMap<string, string | null>
): Promise<CodexHistoryJournalView & HistoryCatchUpJournalView> {
  return captureHistoryCatchUpView(
    journal,
    () =>
      journal.reads.codexHistory(
        { threadId, helper, helperCards, savedSpawns, workingHelpers },
        signal
      ),
    signal
  )
}

/** Planning and commit use the same authoritative saved facts. */
export function sameCodexHistoryJournalView(
  a: CodexHistoryJournalView,
  b: CodexHistoryJournalView
): boolean {
  return (
    a.epoch === b.epoch &&
    a.physicalCursor?.epoch === b.physicalCursor?.epoch &&
    a.physicalCursor?.sequence === b.physicalCursor?.sequence &&
    JSON.stringify([...(a.unresolvedIds ?? [])]) === JSON.stringify([...(b.unresolvedIds ?? [])]) &&
    a.unresolvedOrigin === b.unresolvedOrigin &&
    a.importedAt === b.importedAt &&
    a.hasRows === b.hasRows &&
    a.endedOutside === b.endedOutside &&
    a.latest === b.latest &&
    JSON.stringify(a.latestPosition) === JSON.stringify(b.latestPosition) &&
    JSON.stringify([...(a.terminal ?? [])]) === JSON.stringify([...(b.terminal ?? [])]) &&
    JSON.stringify([...(a.assistants ?? [])]) === JSON.stringify([...(b.assistants ?? [])]) &&
    JSON.stringify([...(a.openTools ?? [])]) === JSON.stringify([...(b.openTools ?? [])]) &&
    a.known.size === b.known.size &&
    [...a.known].every((id) => b.known.has(id)) &&
    sameNativePromptKeys(a.nativePromptKeys, b.nativePromptKeys)
  )
}

function sameNativePromptKeys(
  a: CodexHistoryJournalView['nativePromptKeys'],
  b: CodexHistoryJournalView['nativePromptKeys']
): boolean {
  return a.size === b.size && [...a].every((key) => b.has(key))
}
