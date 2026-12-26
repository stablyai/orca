import { RuntimeClientError } from '../runtime/connection/types'
import { findAxMatches, isCompleteAxTree } from './emulator-ax-match'

const POLL_INTERVAL_MS = 500
// A tree read takes a few seconds on a busy device, so the last one may run past the deadline.
const MIN_READ_TIMEOUT_MS = 5_000
// Tree reads fail with these while a screen animates or the reader warms up.
const TRANSIENT_CODES = new Set(['emulator_error', 'emulator_helper_failed', 'runtime_timeout'])

/** A tap needs a readable screen, not a future screen where a missing label might appear. */
export async function waitForAxLabel<TResponse extends { result: unknown }>(
  readTree: (timeoutMs: number) => Promise<TResponse>,
  label: string,
  { timeoutMs, mode }: { timeoutMs: number; mode: 'tap' | 'present' | 'gone' }
): Promise<TResponse> {
  const deadline = Date.now() + timeoutMs
  let unread: string | undefined
  for (;;) {
    try {
      const response = await readTree(Math.max(deadline - Date.now(), MIN_READ_TIMEOUT_MS))
      const found = findAxMatches(response.result, label).length > 0
      const complete = isCompleteAxTree(response.result)
      if (mode === 'gone' ? !found && complete : found || (mode === 'tap' && complete)) {
        return response
      }
      unread = found || complete ? undefined : 'the accessibility tree is empty or incomplete'
    } catch (error) {
      if (!(error instanceof RuntimeClientError) || !TRANSIENT_CODES.has(error.code)) {
        throw error
      }
      unread = error.message
    }
    const remaining = deadline - Date.now()
    if (remaining <= 0) {
      const outcome = unread
        ? `could not be checked (${unread})`
        : mode === 'gone'
          ? 'was still on screen'
          : 'did not appear on screen'
      throw new RuntimeClientError(
        'emulator_wait_timeout',
        `"${label}" ${outcome} after ${timeoutMs} ms.`
      )
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(POLL_INTERVAL_MS, remaining)))
  }
}
