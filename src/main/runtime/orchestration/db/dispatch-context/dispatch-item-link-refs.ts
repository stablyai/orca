import type { OrchestrationDbConnection } from '../orchestration-db'
import { batchResolveWorkerLineages } from './batch-worker-lineage'

export function dispatchItemLinkRefs(
  connection: OrchestrationDbConnection,
  dispatchId: string
): string[] {
  const rows = connection.db
    .prepare(
      `WITH RECURSIVE chain(id, via_terminal) AS (
         SELECT ?, 0
         UNION
         SELECT d.follow_up_of_dispatch_id, chain.via_terminal
         FROM chain JOIN dispatch_contexts d ON d.id = chain.id
         WHERE d.follow_up_of_dispatch_id IS NOT NULL
         UNION
         SELECT prior.dispatch_id, 1
         FROM chain
         JOIN worker_terminal_resources r ON r.owner_dispatch_id = chain.id
         JOIN worker_terminal_resource_prior_owners prior ON prior.resource_id = r.id
       )
       SELECT id, MIN(via_terminal) AS via_terminal FROM chain GROUP BY id`
    )
    .all(dispatchId)
  const refs: string[] = []
  const former: string[] = []
  for (const row of rows) {
    if (row.via_terminal === 1) {
      former.push(String(row.id))
    } else {
      refs.push(String(row.id))
    }
  }
  if (former.length) {
    // A former owner may have continued elsewhere. Use the same latest dispatch as the item view.
    const { lineages } = batchResolveWorkerLineages(connection, former)
    for (const ref of former) {
      if (lineages.get(ref)?.latest.id === dispatchId) {
        refs.push(ref)
      }
    }
  }
  return refs
}
