import type { AgentJournalCursor } from '../../../../shared/agent-session/journal/agent-session-journal-identity'
import { isRootAgentJournalItem } from '../../../../shared/agent-session/journal/agent-session-journal-producer'
import type { AgentSessionRecord } from '../../../../shared/agent-session/lifecycle/agent-session-record'
import {
  readAgentJournalTurn,
  readAgentJournalTurnOutcome
} from '../../../../shared/agent-session/lifecycle/records/agent-session-turn-record'
import type { JournalWriterCommit } from '../../agent-session-journal/journal-writer-changes'
import type { StructuredAgentSessionStatusState } from './structured-agent-session-status-journal-projection'
import type { TurnCompletionSubscriberRegistry } from './structured-agent-session-turn-completion-subscribers'

/** `turns`: each turn seen running, oldest first, and whether a commit has since ended it with success. */
type Chat = AgentJournalCursor & { turns: Map<string, boolean> }

/** Status names only the newest request and stays busy while a sent message waits, so a reply that
 *  ends as another message arrives is not announced there. Its end is read from the commits. */
export class TurnReplyEnds {
  private readonly chats = new Map<string, Chat>()

  constructor(
    private readonly subscribers: Pick<TurnCompletionSubscriberRegistry, 'broadcast'>,
    private readonly now: () => number
  ) {}

  forget = (sessionId: string): boolean => this.chats.delete(sessionId)

  clear = (): void => this.chats.clear()

  noteCommit = (sessionId: string, commit?: JournalWriterCommit): void => {
    const turns = this.chats.get(sessionId)?.turns
    if (!turns?.size) {
      return
    }
    for (const item of commit?.publication?.items ?? []) {
      const turn = readAgentJournalTurn(item.body)
      if (!turn || !turns.has(turn.turnId) || !isRootAgentJournalItem(item)) {
        continue
      }
      if (turn.state === 'running' || readAgentJournalTurnOutcome(turn) === 'success') {
        turns.set(turn.turnId, turn.state !== 'running')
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
    let chat = this.chats.get(sessionId)
    if (
      !chat ||
      options?.historical ||
      chat.epoch !== cursor.epoch ||
      cursor.sequence < chat.sequence
    ) {
      // First sight, a restore or a rewind: what ended before is history.
      chat = { ...cursor, turns: new Map() }
      this.chats.set(sessionId, chat)
    }
    chat.sequence = cursor.sequence
    for (const [turnId, ended] of chat.turns) {
      if (!ended) {
        continue
      }
      chat.turns.delete(turnId)
      // The feed itself announces or holds an idle chat's newest turn; a continuing goal's are no news.
      if ((turnId !== latest || state.owesWork) && !state.goalContinues) {
        const at = { completedAt: this.now(), journalCursor: { ...cursor } }
        const completion = { scope, sessionId, turnId, outcome: 'success' as const, ...at }
        this.subscribers.broadcast({ type: 'completion', completion }, 'every-reply')
      }
    }
    if (latest !== null && latestRequest?.turnState === 'running' && !chat.turns.has(latest)) {
      chat.turns.set(latest, false)
    }
  }
}
