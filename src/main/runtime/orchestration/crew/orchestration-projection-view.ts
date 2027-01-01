import type { CoordinatorRunStore } from '../db/coordinator-runs/coordinator-run-store'
import type { DispatchLookupStore } from '../db/dispatch-context/dispatch-lookup'
import type { OrchestrationDb, OrchestrationDbConnection } from '../db/orchestration-db'
import type { TaskRow } from '../db/orchestration-records'
import { paneKeyMatchSuffix } from '../db/pane-key-match'
import type { TaskRuntimeLineageRow } from '../db/run-list-page'
import type { RunStore } from '../db/runs/run-store'
import type { TaskStore } from '../db/tasks/task-store'
import type { WorkerTerminalListingStore } from '../db/worker-terminal/worker-terminal-listing'
import type { WorkerTerminalStore } from '../db/worker-terminal/worker-terminal-resource-store'
import type { OrchestrationProjectionFacts } from './orchestration-projection-facts'

/** Everything a presentation reads: the database answers it from SQL, a projection's view from the facts it kept. */
export type OrchestrationProjectionReads = OrchestrationDbConnection & {
  tasks: Pick<TaskStore, 'getTask'>
  runs: Pick<RunStore, 'getRun' | 'runsBoundToPane'>
  coordinatorRuns: Pick<CoordinatorRunStore, 'getActiveCoordinatorRun'>
  dispatchLookup: Pick<
    DispatchLookupStore,
    | 'getActiveDispatchForTerminal'
    | 'getLatestDispatchForTerminal'
    | 'hasRecordedStructuredWorkerSession'
    | 'listSessionDispatchesForPresentation'
    | 'latestSettledAssignments'
  >
  workerTerminals: Pick<
    WorkerTerminalStore,
    'getWorkerTerminalResourceByHandle' | 'getWorkerTerminalResourceByProcessIncarnation'
  >
  terminalListing: Pick<
    WorkerTerminalListingStore,
    'getWorkerAttentionFacts' | 'getWorkerAttentionFactsForDispatches'
  >
}

/** Used only by projection readers; mutations and admission keep the database. */
export class OrchestrationProjectionView implements OrchestrationProjectionReads {
  constructor(
    readonly facts: OrchestrationProjectionFacts,
    private readonly orchestration: OrchestrationDb
  ) {}

  get db(): OrchestrationDb['db'] {
    return this.orchestration.db
  }

  readonly tasks = { getTask: this.getTask.bind(this) }

  readonly runs: OrchestrationProjectionReads['runs'] = {
    getRun: (id) =>
      this.facts.memo(`run:${id}`, [`run:${id}`], () => this.orchestration.runs.getRun(id)),
    runsBoundToPane: (pane) =>
      this.facts.memo(`bound:${pane}`, [`bound:${paneKeyMatchSuffix(pane)}`], () =>
        this.orchestration.runs.runsBoundToPane(pane)
      )
  }

  readonly coordinatorRuns: OrchestrationProjectionReads['coordinatorRuns'] = {
    getActiveCoordinatorRun: () =>
      this.facts.memo('legacy', ['legacy'], () =>
        this.orchestration.coordinatorRuns.getActiveCoordinatorRun()
      )
  }

  readonly dispatchLookup: OrchestrationProjectionReads['dispatchLookup'] = {
    getActiveDispatchForTerminal: (handle, pane) => this.facts.candidates.activeFor(handle, pane),
    getLatestDispatchForTerminal: (handle) => this.facts.candidates.latest(handle),
    hasRecordedStructuredWorkerSession: (session, process) =>
      this.facts.memo(`recorded:${session}:${process}`, [`session:${session}`], () =>
        this.orchestration.dispatchLookup.hasRecordedStructuredWorkerSession(session, process)
      ),
    listSessionDispatchesForPresentation: (now, sessions) =>
      this.facts.candidates.sessions(now, sessions),
    latestSettledAssignments: (sessions) =>
      this.orchestration.dispatchLookup.latestSettledAssignments(sessions)
  }

  readonly workerTerminals: OrchestrationProjectionReads['workerTerminals'] = {
    getWorkerTerminalResourceByHandle: (handle) =>
      this.facts.memo(`resource-handle:${handle}`, [`resource-handle:${handle}`], () =>
        this.orchestration.workerTerminals.getWorkerTerminalResourceByHandle(handle)
      ),
    getWorkerTerminalResourceByProcessIncarnation: (process) =>
      this.facts.memo(`resource-process:${process}`, [`resource-process:${process}`], () =>
        this.orchestration.workerTerminals.getWorkerTerminalResourceByProcessIncarnation(process)
      )
  }

  readonly terminalListing: OrchestrationProjectionReads['terminalListing'] = {
    getWorkerAttentionFactsForDispatches: (ids, now) => this.facts.attention(ids, now),
    getWorkerAttentionFacts: (id, now) => {
      const result = this.facts.attention([id], now).get(id)
      if (!result) {
        throw new Error(`Dispatch ${id} was not found.`)
      }
      return result
    }
  }

  private getTask(id: string): TaskRow | undefined
  private getTask(id: string, run: string): TaskRuntimeLineageRow | undefined
  private getTask(id: string, run?: string): TaskRow | TaskRuntimeLineageRow | undefined {
    const { tasks } = this.orchestration
    return this.facts.memo(
      `task:${id}:${run ?? ''}`,
      [`task:${id}`],
      () => (run === undefined ? tasks.getTask(id) : tasks.getTask(id, run)),
      (task) =>
        task?.created_by_terminal_handle ? [`handle:${task.created_by_terminal_handle}`] : []
    )
  }
}
