import { flattenRetainedSlice } from '../../../../../../shared/text/flatten-retained-slice'
import { brandName } from '../../../../../../shared/quibo/branding'

export const CODEX_BACKFILL_TIMEOUT_SIGNATURE = 'timed out waiting for state db backfill'

export const CODEX_BACKFILL_RECOVERY_NOTICE = [
  'Codex could not start because its session-history index is still incomplete.',
  'Keep Orca open for a few minutes, then retry this pane. Orca attempts background recovery for managed local and WSL homes.'
].join('\n')

const ANSI_ESCAPE_PATTERN =
  // eslint-disable-next-line no-control-regex -- terminal escape sequences contain control bytes
  /\u001b(?:\[[0-9;?]*[ -/]*[@-~]|\][^\u0007\u001b]*(?:\u0007|\u001b\\)?)/g
const DETECTOR_BUFFER_MAX_CHARS = 4096
const SIGNATURE_OVERLAP = CODEX_BACKFILL_TIMEOUT_SIGNATURE.length - 1
const CODEX_BACKFILL_TIMEOUT_PATTERN = new RegExp(CODEX_BACKFILL_TIMEOUT_SIGNATURE, 'i')

export type CodexBackfillErrorDetector = { observe(chunk: string): string | null }

/** Scans one Codex pane's output once for the unambiguous backfill timeout. */
export function createCodexBackfillErrorDetector(): CodexBackfillErrorDetector {
  let tail = ''
  let armed = true
  return {
    observe(chunk: string): string | null {
      if (!armed) {
        return null
      }
      const replacesWindow =
        chunk.length >= DETECTOR_BUFFER_MAX_CHARS &&
        !tail.includes('\x1b') &&
        !chunk.includes('\x1b') &&
        !chunk.includes('\r')
      const normalized = replacesWindow
        ? chunk
        : (tail + chunk).replace(ANSI_ESCAPE_PATTERN, '').replace(/\r/g, '')
      if (!normalized) {
        tail = ''
        return null
      }
      const recent = normalized.slice(-DETECTOR_BUFFER_MAX_CHARS)
      if (!CODEX_BACKFILL_TIMEOUT_PATTERN.test(recent)) {
        tail = retainTimeoutOverlap(recent, tail.length, chunk.length)
        return null
      }
      tail = ''
      armed = false
      return brandName(CODEX_BACKFILL_RECOVERY_NOTICE)
    }
  }
}

function retainTimeoutOverlap(recent: string, previousLength: number, chunkLength: number): string {
  // A split CSI or OSC can disappear on the next pass. Keep signature overlap before it.
  const escape = recent.indexOf('\x1b')
  const mayChange =
    escape !== -1 &&
    (recent.endsWith('\x1b') || recent.includes('\x1b[') || recent.includes('\x1b]'))
  const plainEnd = mayChange ? escape : recent.length
  const carry = recent.slice(Math.max(0, plainEnd - SIGNATURE_OVERLAP))
  return previousLength === 0 || previousLength + chunkLength > carry.length * 2
    ? flattenRetainedSlice(carry)
    : carry
}
