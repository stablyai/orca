import type {
  CodexSession,
  CodexStructuredSessionAdapterDeps
} from '../session-lifecycle/codex-structured-session-state'
import type { KeptCodexTurn } from '../threads/codex-kept-turn-ordinals'
import { isCodexSilentTurnSnapshotToolRunning } from './codex-silent-turn-activity'
import { createCodexSilentTurnWatch } from './codex-silent-turn-watch'

export function attachCodexSilentTurnWatch(input: {
  sessionId: string
  session: CodexSession
  sessions: ReadonlyMap<string, CodexSession>
  deps: Pick<
    CodexStructuredSessionAdapterDeps,
    'silentTurnBudgetMs' | 'silentTurnInterruptTimeoutMs' | 'silentTurnConfirmMs' | 'logger'
  >
  keptTurns: readonly KeptCodexTurn[]
}): void {
  const { sessionId, session, sessions, deps, keptTurns } = input
  const watch = createCodexSilentTurnWatch({
    sessionId,
    session: () => sessions.get(sessionId),
    isCurrent: () => sessions.get(sessionId) === session && !session.ended,
    logger: deps.logger,
    budgetMs: deps.silentTurnBudgetMs,
    interruptTimeoutMs: deps.silentTurnInterruptTimeoutMs,
    confirmMs: deps.silentTurnConfirmMs
  })
  for (const turn of keptTurns) {
    if (turn.threadId === session.threadId && turn.status === 'inProgress') {
      session.dispatchEchoes.opened(session.threadId, turn.turnId)
      watch.seedRunningTurn(
        turn.turnId,
        turn.items.filter(isCodexSilentTurnSnapshotToolRunning).map((item) => item.id)
      )
    }
  }
  session.silentTurnWatch = watch
}
