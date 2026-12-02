import type { WorkerRestFact, WorkerTurnStop } from './worker-turn-stop-report'

export type WorkerRest = Pick<WorkerTurnStop, WorkerRestFact> & {
  reason: Exclude<WorkerTurnStop['reason'], WorkerGone['reason']>
}

export type WorkerGone = Pick<
  WorkerTurnStop,
  'from' | 'lastOutput' | 'cause' | 'leftover' | 'neverStarted' | 'restartsOnMail'
> & { reason: 'exited' | 'lost' | 'never-ready' | 'start-failed' }

/** What an edge saw of its worker. `fence` names the rest: its process or chat turn and when it began,
 *  so the same rest seen twice is one fact and a new rest is another, even in the same presence. */
export type WorkerObservation =
  | {
      presence: 'working'
      /** A turn that began after the worker stopped, though nothing recorded the stop: a new fact. */
      newTurn?: true
    }
  | {
      presence: 'at-rest'
      fence: string
      rest: WorkerRest
      /** The key builds before the presence table gave this rest; its report must not go out twice. */
      legacyStopKey: string
      /** The whole id, for a report those builds did not key by a stop. */
      legacyReportId?: string
      /** A rest the coordinator already knows of: recorded with nothing to report. */
      unreported?: true
    }
  | {
      presence: 'gone'
      /** The process or provider that ended. A worker is gone once until it works again. */
      fence: string
      gone: WorkerGone
      legacyStopKey: string
      keepUsageLimitDeadline?: boolean
      /** Settles the Dispatch in the same transaction as the report, which then names the outcome. */
      settle?: () => WorkerTurnStop['settled']
    }

export type StoredRest = (WorkerRest | (WorkerGone & Pick<WorkerTurnStop, 'settled'>)) & {
  legacyStopKey: string
  legacyReportId?: string
}
