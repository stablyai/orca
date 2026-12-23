import { RuntimeClientError } from '../runtime/connection/types'
import { findAxMatches } from './emulator-ax-match'

const POLL_INTERVAL_MS = 500
// Tree reads fail with these while a screen animates or the reader warms up.
const TRANSIENT_CODES = new Set(['emulator_error', 'emulator_helper_failed'])

/** Reads the tree until `label` is on screen, or with `gone` until it is not. */
export async function waitForAxLabel<TResponse extends { result: unknown }>(
  readTree: () => Promise<TResponse>,
  label: string,
  { timeoutMs, gone }: { timeoutMs: number; gone: boolean }
): Promise<TResponse> {
  const deadline = Date.now() + timeoutMs
  let lastError: unknown
  for (;;) {
    try {
      const response = await readTree()
      lastError = undefined
      if (findAxMatches(response.result, label).length > 0 !== gone) {
        return response
      }
    } catch (error) {
      if (!(error instanceof RuntimeClientError) || !TRANSIENT_CODES.has(error.code)) {
        throw error
      }
      lastError = error
    }
    if (Date.now() + POLL_INTERVAL_MS > deadline) {
      throw (
        lastError ??
        new RuntimeClientError(
          'emulator_wait_timeout',
          `"${label}" ${gone ? 'was still' : 'did not appear'} on screen after ${timeoutMs} ms.`
        )
      )
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_INTERVAL_MS))
  }
}
