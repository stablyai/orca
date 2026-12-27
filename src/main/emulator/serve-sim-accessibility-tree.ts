import { getMainHttpClient } from '../network/http-client'
import { sliceAtCodeUnitLimit } from '../../shared/text/surrogate-safe-text-slice'
import { EmulatorError } from './emulator-errors'
import { normalizeServeSimAxTree, type NormalizedAxNode } from './serve-sim-ax-normalization'

// A cold exhaustive AX walk on the Duo can take 10–14 seconds even when the UI is responsive.
const AX_REQUEST_TIMEOUT_MS = 20_000
const MAX_ERROR_BODY_LENGTH = 512

export async function requestServeSimAccessibilityTree(
  axUrl: string,
  timeoutMs = AX_REQUEST_TIMEOUT_MS
): Promise<NormalizedAxNode[]> {
  try {
    const response = await getMainHttpClient().fetch(axUrl, {
      signal: AbortSignal.timeout(timeoutMs)
    })
    const body = await response.text()
    if (!response.ok) {
      const detail = sliceAtCodeUnitLimit(body, MAX_ERROR_BODY_LENGTH) || response.statusText
      const retry = response.status === 503 ? ' Accessibility may still be warming up; retry.' : ''
      throw new EmulatorError(
        'emulator_helper_failed',
        `serve-sim AX request failed (${response.status}): ${detail}.${retry}`
      )
    }

    let tree: unknown
    try {
      tree = JSON.parse(body)
    } catch {
      throw new EmulatorError('emulator_error', 'serve-sim AX returned invalid JSON.')
    }
    if (
      !Array.isArray(tree) ||
      tree.some((node) => typeof node !== 'object' || node === null || Array.isArray(node))
    ) {
      throw new EmulatorError('emulator_error', 'serve-sim AX returned an invalid tree.')
    }
    // Normalize pixels to the 0..1 coordinates accepted by tap and gesture.
    return normalizeServeSimAxTree(tree)
  } catch (error) {
    if (error instanceof EmulatorError) {
      throw error
    }
    const detail =
      error instanceof Error && error.name === 'TimeoutError'
        ? 'request timed out'
        : error instanceof Error
          ? error.message
          : 'unknown request failure'
    throw new EmulatorError('emulator_helper_failed', `Unable to read serve-sim AX: ${detail}`)
  }
}
