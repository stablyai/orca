import { chatTurn } from '../../../telemetry/existing-session-start'
import { isRootAgentJournalItem } from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { JournalWriterCommit } from '../../agent-session-journal/writing/journal-writer-changes'
import type { SqlAgentSessionJournal as AgentSessionJournal } from '../../agent-session-journal/store/journal-sql-store'
import { readAgentJournalTurn } from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type {
  StructuredAgentSessionHostSession,
  StructuredAgentSessionHostDeps
} from './structured-agent-session-host-types'
import type { StructuredAgentSessionLogger } from './structured-agent-session-logger'

type SettledTurnsListener = (turnItemIds: readonly string[]) => void

/** Route each commit's terminal turn rows only to sinks bound to that exact journal. */
export class StructuredAgentSessionSettledTurnRoutes {
  private readonly routes = new Map<
    string,
    Set<{ journal: AgentSessionJournal; listener: SettledTurnsListener }>
  >()

  constructor(
    private readonly logger: StructuredAgentSessionLogger,
    private readonly agents: () => StructuredAgentSessionHostDeps['agents']
  ) {}

  observe = (
    sessionId: string,
    journal: AgentSessionJournal,
    listener: SettledTurnsListener
  ): (() => void) => {
    let listeners = this.routes.get(sessionId)
    if (!listeners) {
      listeners = new Set()
      this.routes.set(sessionId, listeners)
    }
    const registration = { journal, listener }
    listeners.add(registration)
    return () => {
      const current = this.routes.get(sessionId)
      current?.delete(registration)
      if (current?.size === 0) {
        this.routes.delete(sessionId)
      }
    }
  }

  deliver(
    sessionId: string,
    journal: AgentSessionJournal,
    commit: JournalWriterCommit,
    session: StructuredAgentSessionHostSession | undefined,
    now: () => number
  ): void {
    chatTurn(sessionId, session?.child?.fence, commit)
    const listeners = this.routes.get(sessionId)
    const child =
      session?.child &&
      this.agents()?.registration(session.params.provider)?.adapter.proveExternalHistoryAdvance
        ? session.child
        : null
    if (!listeners?.size && !child) {
      return
    }
    const turnItemIds: string[] = []
    const turns: { itemId: string; turnId: string; userItemId?: string }[] = []
    let completedAt = 0
    for (const item of commit.publication?.items ?? []) {
      const turn = readAgentJournalTurn(item.body)
      if (!turn) {
        continue
      }
      if (turn.state !== 'running') {
        turnItemIds.push(item.itemId)
      }
      if (
        session &&
        child &&
        isRootAgentJournalItem(item) &&
        !item.recovered &&
        !turn.steered &&
        item.turnScope?.kind === 'thread'
      ) {
        if (turn.state === 'running') {
          session.lastProviderTurnCommit = undefined
          turns.length = 0
          continue
        }
        turns.push({ itemId: item.itemId, turnId: turn.turnId, userItemId: turn.userItemId })
        completedAt = Math.max(completedAt, turn.completedAt ?? 0)
      }
    }
    if (session && child && turns.length) {
      session.lastProviderTurnCommit = {
        turns,
        committedAt: Math.max(now(), completedAt),
        epoch: journal.physicalCursor().epoch,
        generation: child.generation,
        fence: child.fence
      }
    }
    if (!listeners || !turnItemIds.length) {
      return
    }
    for (const { journal: bound, listener } of listeners) {
      if (bound !== journal) {
        continue
      }
      try {
        listener(turnItemIds)
      } catch (error) {
        this.logger.warn('delivering settled turns failed', {
          scope: 'journal-delivery',
          sessionId,
          error
        })
      }
    }
  }
}
