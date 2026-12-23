import {
  throwIfSignalAborted,
  waitForPromiseWithSignal
} from '../../../shared/concurrency/abort-signal-reason'
import type { AcpCompactRequest } from '../acp-dialects/acp-compact-request-dialect'
import type { AcpStructuredConnection } from '../process/acp-structured-connection'
import type { InitializeResponse } from '../generated/acp-protocol.generated'

/** Compacts the live session with the agent's own request. A Stop or a close stops waiting at once:
 *  the agent owns the compaction and may still finish it, but nothing here reads an answer that no
 *  longer has a turn, and teardown never waits on one. */
export async function requestAcpCompaction(input: {
  compactRequest: AcpCompactRequest
  connection: Pick<AcpStructuredConnection, 'requestExtension'>
  sessionId: string
  initialized: InitializeResponse
  signal: AbortSignal
}): Promise<void> {
  const { compactRequest, signal } = input
  throwIfSignalAborted(signal)
  const request = compactRequest.request(input.initialized, input.sessionId)
  if (!request) {
    throw new Error(compactRequest.unavailable)
  }
  const answered = input.connection.requestExtension(
    request.method,
    request.params,
    request.timeoutMs
  )
  const refusal = compactRequest.refusal(await waitForPromiseWithSignal(answered, signal))
  if (refusal !== undefined) {
    throw new Error(refusal)
  }
}
