import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { isRootAgentJournalItem } from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalWriterCommit } from '../../agent-session-journal/writing/journal-writer-changes'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import type { TurnCompletionSubscriberRegistry } from './structured-agent-session-turn-completion-subscribers'

/** `waits`: ended while a sent message still waited, which may yet join it. */
type Phase = 'running' | 'ended' | 'waits'
/** `turns`: each turn seen running and not yet announced, oldest first. */
type Chat = AgentJournalCursor & { turns: Map<string, Phase> }

/** Status names only the newest request and stays busy while a sent message waits, so a reply that
 *  ends as another message arrives is not announced there. Its end is read from the commits. */
export class TurnReplyEnds {
  private readonly chats = new Map<string, Chat>()

  constructor(
    private readonly subscribers: Pick<
      TurnCompletionSubscriberRegistry,
      'broadcast' | 'notifyReplyWaits'
    >,
    private readonly now: () => number
  ) {}

  forget = (sessionId: string): boolean => this.chats.delete(sessionId)

  clear = (): void => this.chats.clear()

  /** The feed itself told this end. */
  announced = (sessionId: string, turnId: string): void => {
    this.chats.get(sessionId)?.turns.delete(turnId)
  }

  noteCommit = (sessionId: string, commit?: JournalWriterCommit): void => {
    const turns = this.chats.get(sessionId)?.turns
    if (!turns?.size) {
      return
    }
    for (const item of commit?.publication?.items ?? []) {
      const turn = readAgentJournalTurn(item.body)
      const phase = turn && turns.get(turn.turnId)
      // A late rewrite of a row already waiting is no second end.
      if (!turn || !phase || phase === 'waits' || !isRootAgentJournalItem(item)) {
        continue
      }
      if (turn.state === 'running' || readAgentJournalTurnOutcome(turn) === 'success') {
        turns.set(turn.turnId, turn.state === 'running' ? 'running' : 'ended')
      } else {
        turns.delete(turn.turnId)
      }
    }
  }

  observe(
    sessionId: string,
    scope: AgentSessionRecord['location'],
    cursor: AgentJournalCursor,
    state: StructuredAgentSessionStatusState,
    options?: { historical?: boolean }
  ): void {
    const { latestRequest } = state
    const latest = latestRequest?.kind === 'turn' ? latestRequest.id : null
    const tell = (turnId: string): void => {
      const at = { completedAt: this.now(), journalCursor: { ...cursor } }
      const completion = { scope, sessionId, turnId, outcome: 'success' as const, ...at }
      this.subscribers.broadcast({ type: 'completion', completion }, 'every-reply')
    }
    let chat = this.chats.get(sessionId)
    if (
      !chat ||
      options?.historical ||
      chat.epoch !== cursor.epoch ||
      cursor.sequence < chat.sequence
    ) {
      // First sight, a restore or a rewind: only a reply already told to wait is still owed its end.
      for (const [turnId, phase] of chat?.turns ?? []) {
        if (phase === 'waits') {
          tell(turnId)
        }
      }
      chat = { ...cursor, turns: new Map() }
      this.chats.set(sessionId, chat)
    }
    chat.sequence = cursor.sequence
    for (const [turnId, phase] of chat.turns) {
      // While a goal holds the newest end, its next turn tells it here, or the feed does once it stops.
      const undecided = turnId === latest && (state.owesWork || state.goalContinues)
      if (phase === 'running' || (phase === 'waits' && undecided)) {
        continue
      }
      // A continuing goal's turns are not news until the goal ends.
      const news = phase === 'waits' || !state.goalContinues
      if (news && turnId === latest && state.owesWork) {
        chat.turns.set(turnId, 'waits')
        this.subscribers.notifyReplyWaits(sessionId, turnId)
        continue
      }
      chat.turns.delete(turnId)
      // The feed itself announces or holds an idle chat's newest turn.
      if (news && turnId !== latest) {
        tell(turnId)
      }
    }
    if (latest !== null && latestRequest?.turnState === 'running' && !chat.turns.has(latest)) {
      chat.turns.set(latest, 'running')
    }
  }
}
