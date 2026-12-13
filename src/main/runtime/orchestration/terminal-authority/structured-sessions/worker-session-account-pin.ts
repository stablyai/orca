import type { OrchestrationDb } from '../../db/orchestration-db'
import { resolveStructuredWorkerIdentityForSession } from './structured-worker-authority'

export function workerSessionAccountId(
  sessionId: string,
  db: OrchestrationDb | null
): string | undefined {
  if (!db) {
    return undefined
  }
  const identity = resolveStructuredWorkerIdentityForSession(sessionId, db)
  const resource = identity && db.getWorkerTerminalResourceByHandle(identity.handle)
  const worker = resource && db.getWorkerDispatch(resource.origin_dispatch_id)
  if (!worker) {
    return undefined
  }
  try {
    const options: unknown = JSON.parse(worker.start_options)
    return typeof options === 'object' &&
      options !== null &&
      'account' in options &&
      typeof options.account === 'string' &&
      options.account.length > 0
      ? options.account
      : undefined
  } catch {
    return undefined
  }
}
