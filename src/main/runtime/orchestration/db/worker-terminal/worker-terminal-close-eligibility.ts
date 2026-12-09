import { WORKER_CLOSABLE_STATES } from '../../terminal-authority/release/worker-terminal-ownership'

// The owner Dispatch, local or a paired host's attachment, is in one of `states`.
function ownerStateSql(states: readonly string[]): string {
  const list = states.map((state) => `'${state}'`).join(', ')
  return `(
  EXISTS (
    SELECT 1 FROM worker_dispatches w
     WHERE w.dispatch_id = worker_terminal_resources.owner_dispatch_id AND w.state IN (${list})
  )
  OR EXISTS (
    SELECT 1 FROM remote_dispatch_attachments a
     WHERE a.dispatch_id = worker_terminal_resources.owner_dispatch_id AND a.state IN (${list})
  )
)`
}

// The owner settled in a state Orca may close.
export const OWNER_RELEASABLE_SQL = ownerStateSql(WORKER_CLOSABLE_STATES)

// An armed stop_unknown owner proved its process gone (settleStopUnknownWorkerTerminalAutoRelease).
export const ARMED_OWNER_CLOSABLE_SQL = ownerStateSql([...WORKER_CLOSABLE_STATES, 'stop_unknown'])

// A coordinator's keep-open (`--keep-open`, or a new workspace's default), bounded per host.
export const COORDINATOR_KEPT_SQL = `ownership_state = 'owned' AND release_state = 'retained'
  AND retained_reason = 'user_requested'`
