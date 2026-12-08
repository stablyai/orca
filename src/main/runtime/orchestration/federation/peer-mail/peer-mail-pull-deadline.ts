import { waitForPromiseWithSignal } from '../../../../../shared/concurrency/abort-signal-reason'
import { withTimeout } from '../../../../../shared/concurrency/promise-timeout-fallback'
import { RemoteRuntimeClientError } from '../../../../../shared/remote-runtime/remote-runtime-client-error'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { remoteServerName } from '../remote-owned/remote-owned-reads'

// Past the longest healthy attempt: the server lookup and request queueing, which have no timeout
// of their own, then the 35s pull and its 15s ack or a 20s wait for held-back conversations.
const PULL_ATTEMPT_TIMEOUT_MS = 90_000
const NAME_LOOKUP_TIMEOUT_MS = 15_000

/** A name lookup that never settles falls back to the id rather than keep the loop from starting. */
export function serverNameBeforePulls(
  runtime: Pick<OrcaRuntimeService, 'resolveOrchestrationWorkerServer'>,
  environmentId: string
): Promise<string> {
  return withTimeout(
    remoteServerName(runtime, environmentId),
    NAME_LOOKUP_TIMEOUT_MS,
    environmentId
  )
}

/** Gives up on a pull attempt that never settles, so it cannot hold its server's loop for good. The
 *  signal also releases the pull's place in the request queue; the server keeps unacked items. */
export async function withPullDeadline(
  attempt: (signal: AbortSignal) => Promise<void>
): Promise<void> {
  const deadline = new AbortController()
  const timer = setTimeout(() => {
    deadline.abort(new RemoteRuntimeClientError('runtime_timeout', 'Worker report pull timed out.'))
  }, PULL_ATTEMPT_TIMEOUT_MS)
  timer.unref?.()
  try {
    await waitForPromiseWithSignal(attempt(deadline.signal), deadline.signal)
  } finally {
    clearTimeout(timer)
  }
}
