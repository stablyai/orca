import { stripAnsiControlSequences } from '../../../shared/source-control/ai/generation/commit-message-agent-output'
import {
  dropPemBodyCutFromBegin,
  redactProviderTokens
} from '../../../shared/observability/redactor'
import {
  sliceAtCodeUnitLimit,
  sliceTailAtCodeUnitLimit
} from '../../../shared/text/surrogate-safe-text-slice'

/** Bounded failure output is display-on-demand only; never persist or sync it. */
export type AgentGenerationFailureOutput = {
  label: string
  exitCode: number | null
  stdout: string
  stderr: string
}

// Keep both ends because CLIs print errors at either end; exclude runaway multi-MB captures from memory/IPC.
const STREAM_HEAD_LIMIT = 16 * 1024
const STREAM_TAIL_LIMIT = 48 * 1024
const formatOmissionMarker = (omitted: number): string =>
  `\n\u2026 (${omitted} characters omitted) \u2026\n`
const OMISSION_MARKER_PATTERN = /^\n\u2026 \(\d+ characters omitted\) \u2026\n/
// Covers the sk-, gh*, github_pat_, AKIA and xox key shapes, so one clipped at a cut cannot show;
// longer JWTs and label-anchored values can still leave a fragment. Never more, so a
// whitespace-free stream keeps its ends.
const CUT_EDGE_RUN_LIMIT = 256
// Cc and Cf without tab and newline; ANSI leftovers, bidi and zero-width characters could split a key.
const HIDDEN_CHARACTERS = /(?![\t\n])[\p{Cc}\p{Cf}]/gu

export function captureAgentGenerationFailureOutput(
  label: string,
  exitCode: number | null,
  stdout: string,
  stderr: string
): AgentGenerationFailureOutput | null {
  if (!/\S/.test(stdout) && !/\S/.test(stderr)) {
    return null
  }
  return {
    label,
    exitCode,
    stdout: boundStream(stdout),
    stderr: boundStream(stderr)
  }
}

function boundStream(value: string): string {
  if (value.length <= STREAM_HEAD_LIMIT + STREAM_TAIL_LIMIT) {
    return value
  }
  const head = sliceAtCodeUnitLimit(value, STREAM_HEAD_LIMIT)
  const tail = sliceTailAtCodeUnitLimit(value, STREAM_TAIL_LIMIT)
  const omitted = value.length - head.length - tail.length
  const bounded = `${head}${formatOmissionMarker(omitted)}${tail}`
  // Materialize a flat string so V8 cannot retain the multi-MB parent through a slice.
  return bounded.replace(/$/u, '')
}

export function formatAgentGenerationFailureOutputForDisplay(
  output: AgentGenerationFailureOutput
): string {
  const sections = [`${output.label} exited with code ${output.exitCode ?? 'unknown'}.`]
  const stderr = sanitizeStreamForDisplay(output.stderr)
  if (stderr) {
    sections.push(`[stderr]\n${stderr}`)
  }
  const stdout = sanitizeStreamForDisplay(output.stdout)
  if (stdout) {
    sections.push(`[stdout]\n${stdout}`)
  }
  return sections.join('\n\n')
}

// Copyable preformatted output must retain lines but exclude ANSI/control/bidi formatting and tokens.
// Each side of a cut is redacted on its own, as the omitted text between them is not shown.
function sanitizeStreamForDisplay(value: string): string {
  const cut = splitAtOmission(value)
  if (!cut) {
    return redactProviderTokens(visibleText(value)).trim()
  }
  const head = visibleText(cut.head)
  const tail = visibleText(cut.tail)
  const shownHead = sliceAtCodeUnitLimit(head, head.length - cutEdgeRunLength(head, 'end'))
  const shownTail = sliceTailAtCodeUnitLimit(tail, tail.length - cutEdgeRunLength(tail, 'start'))
  const redactedTail = redactProviderTokens(dropPemBodyCutFromBegin(shownTail))
  return `${redactProviderTokens(shownHead)}${cut.marker}${redactedTail}`.trim()
}

// Capture cuts the head at STREAM_HEAD_LIMIT, or one unit earlier to keep a surrogate pair whole.
function splitAtOmission(value: string): { head: string; marker: string; tail: string } | null {
  if (value.length <= STREAM_HEAD_LIMIT + STREAM_TAIL_LIMIT) {
    return null
  }
  for (const headLength of [STREAM_HEAD_LIMIT, STREAM_HEAD_LIMIT - 1]) {
    const marker = OMISSION_MARKER_PATTERN.exec(value.slice(headLength))?.[0]
    if (marker) {
      return {
        head: value.slice(0, headLength),
        marker,
        tail: value.slice(headLength + marker.length)
      }
    }
  }
  return null
}

function visibleText(value: string): string {
  return stripAnsiControlSequences(value.replace(/\r\n?/g, '\n')).replace(HIDDEN_CHARACTERS, '')
}

// The non-whitespace run touching a cut may be a clipped token no pattern can recognise.
function cutEdgeRunLength(text: string, edge: 'start' | 'end'): number {
  let length = 0
  while (length < CUT_EDGE_RUN_LIMIT && length < text.length) {
    const character = text.charAt(edge === 'start' ? length : text.length - 1 - length)
    if (/\s/.test(character)) {
      break
    }
    length += 1
  }
  return length
}
