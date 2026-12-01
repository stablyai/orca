import { isStructuredWorkerHandle } from '../../../../../shared/orchestration/workers/structured-worker-handle'
import type { WorkerDispatchRow } from '../orchestration-records'

/**
 * Whether a failed worker with no terminal row of its own holds no terminal at all. Callers check
 * the missing row. A created PTY records its row before boot, but a chat worker's row waits for
 * hand-over (`recordCreatedWorkerTerminalCustody` skips structured sessions), and a start that fails
 * before then discards that chat (`tearDownFailedWorkerStart`). Its handle names a chat that is
 * gone. A plain terminal handle without a row is a reused one, still the user's, so it stays held.
 */
export function failedWorkerOwnsNoTerminal(
  worker: Pick<WorkerDispatchRow, 'state' | 'agent_terminal_handle'>
): boolean {
  return (
    worker.state === 'failed' &&
    (worker.agent_terminal_handle === null ||
      isStructuredWorkerHandle(worker.agent_terminal_handle))
  )
}
