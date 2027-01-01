import { setTimeout as delay } from 'node:timers/promises'
import { temporaryAcpProviderAnswer } from '../transport/acp-errors'

/** Bounded retry delays for agents that transiently reject early config writes with `session_busy`. */
export const ACP_SESSION_BUSY_BACKOFFS_MS = [500, 500, 1_000, 1_000] as const

/** A bounded retry, owned by the operation that can still use the answer. */
export async function retryAcpRequest<T>(
  request: () => Promise<T>,
  operation: { signal?: AbortSignal; assertCurrent: () => void },
  retryable: (error: unknown) => boolean = temporaryAcpProviderAnswer,
  backoffsMs: readonly number[] = [250, 500]
): Promise<T> {
  const assertCurrent = () => {
    operation.signal?.throwIfAborted()
    operation.assertCurrent()
  }
  for (const backoffMs of backoffsMs) {
    assertCurrent()
    try {
      return await request()
    } catch (error) {
      if (!retryable(error)) {
        throw error
      }
    }
    await delay(backoffMs, undefined, { signal: operation.signal })
  }
  assertCurrent()
  return request()
}
