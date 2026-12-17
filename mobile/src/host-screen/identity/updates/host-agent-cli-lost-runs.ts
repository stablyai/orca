import { subscribeSharedClientEvents } from '../../../transport/connection/shared-client-events'
import type { RpcClient } from '../../../transport/rpc/rpc-client-contract'

/** One computer's runs whose answer never arrived. */
type LostRuns = { unanswered: ReadonlyMap<unknown, unknown> }

const followed = new WeakMap<LostRuns, { client: RpcClient; stop: () => void }>()

/** Calls `recheck` as updates finish on the computer, until none of its runs is unanswered. */
export function followLostRuns(
  runs: LostRuns,
  client: RpcClient,
  recheck: (runId?: string) => void
): void {
  if (followed.get(runs)?.client === client) {
    return
  }
  followed.get(runs)?.stop()
  const stop = subscribeSharedClientEvents(client, (event) => {
    if (runs.unanswered.size === 0) {
      followed.get(runs)?.stop()
      followed.delete(runs)
      return
    }
    // A stream that just opened may have missed the finish.
    const opened = event.type === 'ready' && !('joined' in event)
    if (event.type === 'agentCliUpdateFinished' || opened) {
      recheck(event.type === 'agentCliUpdateFinished' ? event.runId : undefined)
    }
  })
  followed.set(runs, { client, stop })
}
