import type { RemoteDispatchRow } from './remote-dispatch-records'

const SETTLED_WORKER_STATES = ['succeeded', 'failed', 'stopped', 'abandoned']
const ACTIVE_DISPATCH_STATUSES = ['pending', 'dispatched']

/** Proof the server's worker is done: a settled worker, or a settled context-only Dispatch. */
export function isRemoteDispatchTerminal(
  record: Pick<RemoteDispatchRow, 'status' | 'worker_state'>
): boolean {
  return record.worker_state === null
    ? !ACTIVE_DISPATCH_STATUSES.includes(record.status)
    : SETTLED_WORKER_STATES.includes(record.worker_state)
}

export function isRemoteDispatchActive(record: Pick<RemoteDispatchRow, 'status'>): boolean {
  return ACTIVE_DISPATCH_STATUSES.includes(record.status)
}
