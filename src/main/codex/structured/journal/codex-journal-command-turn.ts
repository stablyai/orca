// Command-carrying provider turns share the command's journal turn instead of creating a second one.

import { AGENT_JOURNAL_THREAD_SCOPE } from '../../../../shared/agent-session/journal/agent-session-journal-types'
import type { AgentJournalTurnScope } from '../../../../shared/agent-session/journal/agent-session-journal-turn-scope'
import { agentJournalItemKey } from '../../../../shared/agent-session/journal/agent-session-journal-item-key'
import { agentJournalTurnBody } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import { providerDiagnostic } from '../../../../shared/agent-session/failures/agent-session-failure'
import { agentSessionFailureWords } from '../../../../shared/agent-session/failures/agent-session-failure-words'
import { TUI_AGENT_DISPLAY_NAMES } from '../../../../shared/agent-launch/catalog/tui-agent-display-names'
import type { JournalLifecycleIdentityMutationInput } from '../../../native-chat/agent-session-journal/writing/journal-lifecycle-mutation'
import type { StructuredAgentSessionCommandRun } from '../../../native-chat/agent-session-wire/providers/structured-agent-session-adapter'
import { structuredCompactionOutcome } from '../../../native-chat/agent-session-wire/operations/structured-conversation-command-outcome'
import { STOP_DECIDES_FAILURE_MS } from '../../../native-chat/agent-session-journal/context-epochs/journal-stop-turn-end'
import { readCodexJournalRecord } from './codex-structured-journal-translation-values'
import { readCodexTurnId } from '../../app-server/codex-structured-thread-facts'
import type { StructuredAgentSessionEventSink } from '../../../native-chat/agent-session-wire/journal-ingress/structured-agent-session-event-sink'
import {
  codexTerminalRowIdentity,
  writeCodexFailureRow,
  type CodexFailureStop
} from './codex-frame-row-write'
import {
  CODEX_JOURNAL_ADMITTED,
  type CodexJournalTranslationAdmission
} from './codex-structured-journal-contracts'

/** A carried command's end: its own failure row, if any, apart from the rows that settle it. */
export type CodexCommandEnd = {
  failure: {
    row: JournalLifecycleIdentityMutationInput & { kind: 'item' }
    stop: CodexFailureStop
    /** Codex's own error row for the turn, which this one repeats where it shows. */
    unlessItemId?: string
  } | null
  mutations: JournalLifecycleIdentityMutationInput[]
}

/** A command's failure row, decided by the writer like Codex's own error rows, ahead of the batch
 *  that settles the command; a sink that can't decide at its writer gets it in that batch. */
export function writeCodexCommandFailure(
  sink: StructuredAgentSessionEventSink,
  end: CodexCommandEnd
): {
  admission: CodexJournalTranslationAdmission
  mutations: JournalLifecycleIdentityMutationInput[]
} {
  if (!end.failure) {
    return { admission: CODEX_JOURNAL_ADMITTED, mutations: end.mutations }
  }
  const { row, stop, unlessItemId } = end.failure
  if (!sink.tryReviseResolvedItem) {
    // As before: Codex's own error frame stands for the command's failure.
    const rows = unlessItemId ? [] : [row]
    return { admission: CODEX_JOURNAL_ADMITTED, mutations: [...rows, ...end.mutations] }
  }
  return {
    admission: writeCodexFailureRow(
      sink,
      row.identity,
      row.body,
      { turnScope: row.turnScope },
      stop,
      unlessItemId
    ),
    mutations: end.mutations
  }
}

type CarriedCommand = {
  command: StructuredAgentSessionCommandRun
  /** The thread that claimed it: another thread's turn under the same id is that thread's own. */
  threadId: string
  compacted: boolean
  failureShown: boolean
}

// Settled commands whose provider turn Codex may still repeat a failed completion for. A link goes
// once it is older than the Stop's window: a repeat after that is past the Stop's window too, so it
// is a real failure with or without the link. Ages read the frames' receipt clock, the clock the
// Stop rule compares, so a link can be evicted early on a clock jump, as that rule can misjudge
// one. Each link is a whole provider turn, so a chat settles a few inside one window; past this
// cap the oldest goes even inside it, only to bound memory. Reuse counts share the cap.
const MAX_SETTLED_COMMAND_TURNS = 64

const threadTurnKey = (threadId: string, providerTurnId: string): string =>
  `${threadId}\u0000${providerTurnId}`

export class CodexJournalCommandTurn {
  // Sent but not yet claimed by a provider turn.
  private awaiting: StructuredAgentSessionCommandRun | null = null
  private readonly carried = new Map<string, CarriedCommand>()
  // Thread and provider turn -> the settled command's journal turn, so a repeat meets the command's
  // Stop. `reuse`: how many turns before it reused the id, as its settlement id says.
  private readonly settledTurns = new Map<
    string,
    { turnId: string; settledAt: number; reuse: number }
  >()
  // Started turns that reuse a settled command's id, until they settle: the command's settlement
  // already took the plain settlement id, so theirs is told apart by this count.
  private readonly reusing = new Map<string, number>()

  begin(command: StructuredAgentSessionCommandRun): void {
    this.awaiting = command
  }

  /** A turn that starts under a provider turn id of its thread, Codex's own or a command's, is a
   *  new turn: a settled command's link no longer speaks for that id. */
  started(threadId: string, providerTurnId: string): void {
    const key = threadTurnKey(threadId, providerTurnId)
    const link = this.settledTurns.get(key)
    if (link) {
      this.settledTurns.delete(key)
      this.reusing.set(key, link.reuse + 1)
      // A reusing turn that never ends would keep its count: past the cap the oldest goes, and
      // that turn's end then meets the plain settlement id, as a reuse does once its link is gone.
      const oldest = this.reusing.keys().next().value
      if (this.reusing.size > MAX_SETTLED_COMMAND_TURNS && oldest !== undefined) {
        this.reusing.delete(oldest)
      }
    }
  }

  /** Set only for a turn that reuses a settled command's provider turn id. */
  settlementReuse(threadId: string, providerTurnId: string): number | undefined {
    return this.reusing.get(threadTurnKey(threadId, providerTurnId))
  }

  forget(turnId: string): void {
    if (this.awaiting?.turnId === turnId) {
      this.awaiting = null
    }
  }

  // Repeated claims must return the same command when a refused frame is retried.
  claim(threadId: string, providerTurnId: string): StructuredAgentSessionCommandRun | null {
    const carried = this.carriedOn(threadId, providerTurnId)
    if (carried || !this.awaiting) {
      return carried?.command ?? null
    }
    const command = this.awaiting
    this.awaiting = null
    this.carried.set(providerTurnId, { command, threadId, compacted: false, failureShown: false })
    return command
  }

  isCarrying(providerTurnId: string): boolean {
    return this.carried.has(providerTurnId)
  }

  scopeFor(providerTurnId: string): AgentJournalTurnScope | null {
    const carried = this.carried.get(providerTurnId)
    return carried
      ? { kind: 'turn', turnItemId: agentJournalItemKey(carried.command.identity) }
      : null
  }

  /** The journal turn a provider turn's rows belong to: the command's own when it carries or
   *  carried one on this thread. */
  journalTurnId(threadId: string, providerTurnId: string): string {
    return (
      this.carriedOn(threadId, providerTurnId)?.command.turnId ??
      this.settledTurns.get(threadTurnKey(threadId, providerTurnId))?.turnId ??
      providerTurnId
    )
  }

  /** An unclaimed command has no provider turn to interrupt. */
  providerTurnId(turnId: string): string | undefined {
    if (this.awaiting?.turnId === turnId) {
      return undefined
    }
    for (const [providerTurnId, { command }] of this.carried) {
      if (command.turnId === turnId) {
        return providerTurnId
      }
    }
    return turnId
  }

  compacted(threadId: string, providerTurnId: string): void {
    const carried = this.carriedOn(threadId, providerTurnId)
    if (carried) {
      carried.compacted = true
    }
  }

  end(
    providerTurnId: string,
    ended: {
      threadId: string
      status: string | null
      error: string | null
      completedAt: number
    }
  ): CodexCommandEnd {
    const carried = this.carriedOn(ended.threadId, providerTurnId)
    if (!carried) {
      return { failure: null, mutations: [] }
    }
    const { command } = carried
    const detail = ended.error === null ? undefined : providerDiagnostic(ended.error, 'person')
    const verdict = structuredCompactionOutcome({
      compacted: carried.compacted,
      interruptRequested: ended.status === 'interrupted',
      failed: ended.status !== 'completed' || detail ? (detail ? { detail } : {}) : null
    })
    const turnScope = { kind: 'turn' as const, turnItemId: agentJournalItemKey(command.identity) }
    // Successful compaction already has Codex's marker; do not add a second status row. After
    // Codex's own error frame, the writer adds this row only where a Stop dropped that frame's row.
    const failure = verdict.failure
      ? {
          row: {
            kind: 'item' as const,
            identity: command.resultIdentity,
            body: {
              kind: 'status' as const,
              ...agentSessionFailureWords(verdict.failure, {
                surface: 'row',
                agentName: TUI_AGENT_DISPLAY_NAMES.codex
              }),
              tone: 'error' as const
            },
            turnScope
          },
          stop: { turnId: command.turnId, endedAt: ended.completedAt },
          ...(carried.failureShown
            ? {
                unlessItemId: agentJournalItemKey(
                  codexTerminalRowIdentity(ended.threadId, providerTurnId)
                )
              }
            : {})
        }
      : null
    const mutations: JournalLifecycleIdentityMutationInput[] = [
      {
        kind: 'item',
        identity: command.identity,
        body: agentJournalTurnBody({
          ...command.running,
          providerTurnId,
          state: verdict.outcome === 'cancellation' ? 'interrupted' : 'completed',
          outcome: verdict.outcome,
          completedAt: ended.completedAt
        }),
        turnScope: AGENT_JOURNAL_THREAD_SCOPE
      }
    ]
    return { failure, mutations }
  }

  // Codex's own terminal error frame was admitted: the command's row only repeats it. A frame
  // that names no turn belongs to the active one, as its row does.
  errorShown(threadId: string, params: unknown, activeTurnId: string | null = null): void {
    const providerTurnId = readCodexTurnId(params) ?? activeTurnId
    const carried = providerTurnId ? this.carriedOn(threadId, providerTurnId) : undefined
    // Retried stream errors do not end the command.
    if (carried && readCodexJournalRecord(params).willRetry !== true) {
      carried.failureShown = true
    }
  }

  settled(threadId: string, providerTurnId: string, settledAt: number): void {
    const key = threadTurnKey(threadId, providerTurnId)
    // A repeat of this end reuses a settlement id already written, so it needs no count.
    const reuse = this.reusing.get(key) ?? 0
    this.reusing.delete(key)
    const carried = this.carriedOn(threadId, providerTurnId)
    if (!carried) {
      return
    }
    this.carried.delete(providerTurnId)
    this.settledTurns.delete(key)
    this.settledTurns.set(key, { turnId: carried.command.turnId, settledAt, reuse })
    // Oldest first: stop at the first link still inside the window.
    for (const [id, link] of this.settledTurns) {
      if (
        settledAt - link.settledAt <= STOP_DECIDES_FAILURE_MS &&
        this.settledTurns.size <= MAX_SETTLED_COMMAND_TURNS
      ) {
        break
      }
      this.settledTurns.delete(id)
    }
  }

  private carriedOn(threadId: string, providerTurnId: string): CarriedCommand | undefined {
    const carried = this.carried.get(providerTurnId)
    return carried?.threadId === threadId ? carried : undefined
  }

  clear(): void {
    this.awaiting = null
    this.carried.clear()
    this.settledTurns.clear()
    this.reusing.clear()
  }
}
