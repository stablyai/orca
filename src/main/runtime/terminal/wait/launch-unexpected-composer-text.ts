import type { TuiAgent } from '../../../../shared/agent-launch/catalog/tui-agent'
import type { RuntimeHeadlessTerminal } from '../records/runtime-terminal-state-records'
import { isAntigravityComposerRule } from '../../../../shared/terminal/input/antigravity-composer'

const ANTIGRAVITY_CARET_RE = /^>(?:\s|$)/
const ANTIGRAVITY_CARET_TEXT_RE = /^>\s+\S/
const ANTIGRAVITY_MODE_HINT_RE = /^>\s+[a-z][a-z-]*\s+mode:\s/i
// Why String.raw: the orcad bundle must stay ASCII, and oxfmt unescapes \uXXXX in regex literals.
const BRAILLE_SPINNER_RE = new RegExp(String.raw`^[\u2800-\u28ff]`)
const ANTIGRAVITY_NON_IDLE_FOOTER_RE = new RegExp(
  String.raw`esc to cancel|\u2191\/\u2193|enter\s+(?:select|confirm)|tab\s+complete`,
  'i'
)
const MAX_COMPOSER_LINES = 12
const MAX_FOOTER_ROWS = 8

/** True when a quiet Antigravity screen rests at its framed composer with unexpected text instead of an empty or mode-hint prompt. */
export function hasAntigravityUnexpectedComposerText(lines: readonly string[]): boolean {
  const start = Math.max(0, lines.length - (MAX_COMPOSER_LINES + MAX_FOOTER_ROWS + 4))
  const rules: number[] = []
  for (let index = start; index < lines.length; index += 1) {
    if (isAntigravityComposerRule(lines[index])) {
      rules.push(index)
    }
  }
  for (let pair = rules.length - 1; pair >= 1; pair -= 1) {
    const top = rules[pair - 1]
    const bottom = rules[pair]
    const bodyCount = bottom - top - 1
    if (
      bodyCount < 1 ||
      bodyCount > MAX_COMPOSER_LINES ||
      lines.length - 1 - bottom > MAX_FOOTER_ROWS
    ) {
      continue
    }
    const first = lines[top + 1]
    // Skip non-composer trays (e.g. background tasks) below the composer, but stop at the composer itself.
    if (!ANTIGRAVITY_CARET_RE.test(first)) {
      continue
    }
    if (!ANTIGRAVITY_CARET_TEXT_RE.test(first) || ANTIGRAVITY_MODE_HINT_RE.test(first)) {
      return false
    }
    if (top > 0 && BRAILLE_SPINNER_RE.test(lines[top - 1])) {
      return false
    }
    return !lines
      .slice(bottom + 1)
      .some((line) => ANTIGRAVITY_NON_IDLE_FOOTER_RE.test(line) || BRAILLE_SPINNER_RE.test(line))
  }
  return false
}

/** Cache the caught-up viewport check per grid state so quiet stalled launch polls scan once. */
export function hasCachedUnexpectedLaunchComposerText(args: {
  state: Pick<
    RuntimeHeadlessTerminal,
    'outputSequence' | 'unrepaintedReflowGrid' | 'launchUnexpectedComposerCache'
  > | null
  appliedSize: { cols: number; rows: number } | null
  ptyOutputSequence: number
  awaitingUserInput: boolean
  agent: TuiAgent | null
  readScreenLines: () => readonly string[] | null
  readTypedText: () => string | null
}): boolean {
  const { state, appliedSize, ptyOutputSequence, awaitingUserInput, agent } = args
  if (
    awaitingUserInput ||
    !state ||
    !appliedSize ||
    state.unrepaintedReflowGrid !== undefined ||
    state.outputSequence !== ptyOutputSequence
  ) {
    return false
  }
  const { cols, rows } = appliedSize
  const cached = state.launchUnexpectedComposerCache
  if (
    cached &&
    cached.outputSequence === state.outputSequence &&
    cached.cols === cols &&
    cached.rows === rows &&
    cached.agent === agent
  ) {
    return cached.result
  }
  let result: boolean
  if (agent === 'antigravity') {
    const lines = args.readScreenLines()
    if (lines === null) {
      return false
    }
    result = hasAntigravityUnexpectedComposerText(lines)
  } else {
    const typed = args.readTypedText()
    result = typed !== null && typed.length > 0
  }
  state.launchUnexpectedComposerCache = {
    outputSequence: state.outputSequence,
    cols,
    rows,
    agent,
    result
  }
  return result
}
