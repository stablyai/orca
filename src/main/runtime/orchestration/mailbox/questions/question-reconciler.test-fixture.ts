import type { OrchestrationDb } from '../../db/orchestration-db'
import { QuestionReconciler, type QuestionReconcilerDeps } from './question-reconciler'

/** A reconciler whose parties are all at rest with no mail coming: each question it takes is told.
 *  `reads` overrides any of those facts. */
export function startRestingQuestionReconciler(
  db: OrchestrationDb,
  notices: QuestionReconcilerDeps['notices'],
  reads: Partial<QuestionReconcilerDeps['reads']> = {},
  holds?: QuestionReconcilerDeps['holds']
): { reconciler: QuestionReconciler; stop: () => void } {
  const reconciler = new QuestionReconciler(db, {
    reads: {
      liveSession: (root) => root,
      chatRunning: async () => false,
      chatReceiving: () => null,
      chatHandingOver: () => false,
      terminal: () => null,
      terminalHandingOver: () => false,
      botDeleted: () => false,
      ...reads
    },
    notifyReminder: () => {},
    readable: () => true,
    notices,
    holds,
    sessionParty: (sessionId) => `session:${sessionId}`,
    terminalParty: () => null
  })
  return { reconciler, stop: reconciler.start() }
}
