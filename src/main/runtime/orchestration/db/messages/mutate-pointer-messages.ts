import type { OrchestrationDb } from '../orchestration-db'
import { ORCHESTRATION_DELIVERY_BATCH_LIMIT } from './mailbox-routing-page'

export function mutatePointerMessages(
  db: OrchestrationDb,
  ids: string[],
  build: (placeholders: string) => { sql: string; leadingParams: (string | number)[] },
  options?: { requireAll?: boolean }
): number {
  if (ids.length === 0) {
    return 0
  }
  let changed = 0
  db.db.exec('SAVEPOINT mailbox_pointer_enter_mutation')
  try {
    for (let offset = 0; offset < ids.length; offset += ORCHESTRATION_DELIVERY_BATCH_LIMIT) {
      const batch = ids.slice(offset, offset + ORCHESTRATION_DELIVERY_BATCH_LIMIT)
      const mutation = build(batch.map(() => '?').join(','))
      changed += Number(
        db.db.prepare(mutation.sql).run(...mutation.leadingParams, ...batch).changes
      )
    }
    if (options?.requireAll && changed !== ids.length) {
      db.db.exec('ROLLBACK TO mailbox_pointer_enter_mutation')
      db.db.exec('RELEASE mailbox_pointer_enter_mutation')
      return 0
    }
    db.db.exec('RELEASE mailbox_pointer_enter_mutation')
    return changed
  } catch (error) {
    db.db.exec('ROLLBACK TO mailbox_pointer_enter_mutation')
    db.db.exec('RELEASE mailbox_pointer_enter_mutation')
    throw error
  }
}
