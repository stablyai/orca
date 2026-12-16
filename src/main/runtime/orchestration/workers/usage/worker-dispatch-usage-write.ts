import type { OrchestrationDbConnection } from '../../db/orchestration-db'
import type { WorkerDispatchUsage } from './worker-dispatch-usage'

/** One statement per settled Dispatch, once: a recorded row is never rewritten. */
export function writeWorkerDispatchUsage(
  { db }: OrchestrationDbConnection,
  dispatchId: string,
  usage: WorkerDispatchUsage
): void {
  db.prepare('UPDATE dispatch_contexts SET usage = ? WHERE id = ? AND usage IS NULL').run(
    JSON.stringify(usage),
    dispatchId
  )
}
