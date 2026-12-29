import { countAgentTuiInputLines } from './agent-tui-input-clear'
import { sanitizeAgentPromptText } from './agent-prompt-sanitize'
import {
  isClaudePastedTextChipDraft,
  PASTED_TEXT_LINES_PLACEHOLDER
} from './claude-pasted-text-chip'
import { terminalDisplayWidth } from '../../terminal/display-width/terminal-display-width'
import { AGENT_PROMPT_EFFECT_TIMEOUT_MS } from '../../orchestration/orchestration-timing-budgets'
import type { TerminalAgent } from '../../agent-status/identity/terminal-agent'
import { isTuiAgent, TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'

export const AGENT_PROMPT_BRACKETED_PASTE_START = '\x1b[200~'
export const AGENT_PROMPT_BRACKETED_PASTE_END = '\x1b[201~'
export const AGENT_PROMPT_SUBMIT = '\r'
/** Claude may leave a draft unsent when paste-end and Enter share a write; send Enter separately after this delay. */
export const AGENT_PROMPT_POST_PASTE_SUBMIT_DELAY_MS = 50

/** Unknown agents retain Claude's lead; known non-Claude TUIs need it separately because Codex drops typed text sharing the paste write (STA-8200). */
export function agentPromptTakesLeadLine(agent: TerminalAgent | null | undefined): boolean {
  return !isTuiAgent(agent) || TUI_AGENT_CONFIG[agent].pasteNeedsTypedRequest === true
}

/** OMP recognizes a submitted bracketed paste only when Enter shares its PTY write. */
export function agentPromptSubmitJoinsPasteFrame(agent: TerminalAgent | null | undefined): boolean {
  return agent === 'omp'
}

// Win11 bundled ConPTY ingest, 16KiB chunks: 2KB=14/25ms, 8KB=60/89ms, 40KB=347/440ms, 160KB=1662/1499ms, 320KB=3342/2969ms on two hosts. 64B/ms gives 1.5x margin over the slowest slope (0.0104ms/B); rendering was ~0ms.
const WINDOWS_CONPTY_INGEST_BYTES_PER_MS = 64
// macOS ingests 320KB in ~26ms; noise-dominated smaller samples justify 3x margin (about 4.1s at 16MiB).
const DEFAULT_PASTE_INGEST_BYTES_PER_MS = 4_096
// Bytes arriving does not prove the child attached the paste; retain 500ms settle, including measured 15–25ms fixed intercept.
const AGENT_PROMPT_SUBMIT_SETTLE_MS = 500

/** Ingest floor uses the PTY transport host platform, not the child command's OS. */
export function getTerminalPasteIngestMs(platform: NodeJS.Platform, byteLength: number): number {
  if (!Number.isFinite(byteLength) || byteLength <= 0) {
    return 0
  }
  return Math.ceil(
    byteLength /
      (platform === 'win32'
        ? WINDOWS_CONPTY_INGEST_BYTES_PER_MS
        : DEFAULT_PASTE_INGEST_BYTES_PER_MS)
  )
}

/** Largest paste whose host-ingest floor fits in `budgetMs`. */
export function getMaxTerminalPasteBytesForIngestMs(
  platform: NodeJS.Platform,
  budgetMs: number
): number {
  if (!Number.isFinite(budgetMs) || budgetMs <= 0) {
    return 0
  }
  const bytesPerMs =
    platform === 'win32' ? WINDOWS_CONPTY_INGEST_BYTES_PER_MS : DEFAULT_PASTE_INGEST_BYTES_PER_MS
  return Math.floor(budgetMs * bytesPerMs)
}

// Why: a TUI reading Windows console input records consumes a paste one key event at a time, and
// Codex 0.162.1 on a low-spec Win11 host took 5.1 s for 1,849 chars and 21.1 s for 9,249 (~2.3 ms/char).
const WINDOWS_INPUT_RECORD_PASTE_MS_PER_CHAR = 3

/** How long an input-record TUI on a Windows host takes to read `text` as key events. */
export function getWindowsInputRecordPasteBurstMs(
  platform: NodeJS.Platform,
  agent: TerminalAgent | null | undefined,
  text: string
): number {
  return platform === 'win32' &&
    isTuiAgent(agent) &&
    TUI_AGENT_CONFIG[agent].windowsInputRecordPasteNewline
    ? text.length * WINDOWS_INPUT_RECORD_PASTE_MS_PER_CHAR
    : 0
}

/** How long a held prompt may still need Enter: an input-record TUI's paste burst, or a composer not yet submit-ready. */
export function getAgentPromptHeldSubmitBudgetMs(
  platform: NodeJS.Platform,
  agent: TerminalAgent | null | undefined,
  pastePayload: string
): number {
  if (!isTuiAgent(agent)) {
    return 0
  }
  const config = TUI_AGENT_CONFIG[agent]
  const startupMs = config.submitRetryBudgetMs ?? 0
  const pasteBurstMs = getWindowsInputRecordPasteBurstMs(platform, agent, pastePayload)
  // Why the cap: with the render gate (<= 8 s + ingest), ingest itself and this wait plus one
  // recheck, delivery stays <= 40 s, inside worker-start's 50 s grace once observation is shortened.
  const capMs =
    AGENT_PROMPT_EFFECT_TIMEOUT_MS -
    2 * getTerminalPasteIngestMs(platform, Buffer.byteLength(pastePayload, 'utf8'))
  return Math.max(0, Math.min(Math.max(startupMs, pasteBurstMs), capMs))
}

// Codex dedupes a repeated placeholder label as `[Pasted Content N chars] #2`, and wraps it at its spaces.
export const PASTED_CONTENT_PLACEHOLDER = /\[Pasted\s+Content\s+(\d+)\s+chars\](?:\s+#\d+)?/g
// Why: a held 10,312-char prompt with 142 LFs read as 10,597 on Windows Codex 0.162.1, i.e. 2 more
// per LF plus 1 per Enter the burst absorbed; the slack absorbs small counting drift.
const HELD_PROMPT_EXTRA_CHARS_PER_LINE_FEED = 2
const HELD_PROMPT_COUNT_SLACK_CHARS = 8
const HELD_PROMPT_TEXT_MIN_CHARS = 32
// OpenCode collapses a paste of 3+ lines or more than 150 chars to its trimmed text's line count,
// unless its `prompt.paste` config is 'full'.
const OPENCODE_PASTED_LINES_PLACEHOLDER = /^\[Pasted ~(\d+) lines\]$/
// Copilot collapses multi-line pastes into `[Paste #1 - N lines]` (#44248); require #1 so an earlier user paste is never submitted.
const COPILOT_PASTED_LINES_PLACEHOLDER = /^\[Paste #1 - (\d+) lines?\]$/
// Antigravity's `[Pasted text #1 N chars]`, Kimi's and Pi's `[paste #1 N chars]` and Vibe's `[Pasted N characters]`.
const PASTED_CHARS_PLACEHOLDER =
  /^\[(?:(?:Pasted text|paste) #\d+ |Pasted )(\d+) char(?:s|acters)?\]$/
const OPENCODE_PASTE_COLLAPSE_MIN_LINES = 3
const OPENCODE_PASTE_COLLAPSE_OVER_CHARS = 150
const CURSOR_PASTE_COLLAPSE_OVER_CHARS = 800
// dsh-tui 0.20 folds a paste of 6+ lines or 600+ chars into `▸ N lines・M chars・<first line>・hover
// to peek` (zh `N 行・M 字`); String.raw keeps the orcad bundle ASCII.
const DSH_PASTE_FOLD_CHIP = new RegExp(
  String.raw`^\u25B8 (\d+) (?:lines|\u884C)\u30FB(\d+) (?:chars|\u5B57)\u30FB[^\n]*$`
)

/** The text OpenCode measures a paste of `prompt` by. */
function openCodePasteText(prompt: string): string {
  return sanitizeAgentPromptText(prompt).replace(/\r\n?/g, '\n').trim()
}

/** Whether OpenCode's default paste handling shows `prompt` as `[Pasted ~N lines]`. */
export function openCodeCollapsesPaste(prompt: string): boolean {
  const pasted = openCodePasteText(prompt)
  return (
    pasted.length > OPENCODE_PASTE_COLLAPSE_OVER_CHARS ||
    countAgentTuiInputLines(pasted) >= OPENCODE_PASTE_COLLAPSE_MIN_LINES
  )
}

/** Whether Cursor Agent shows `prompt` as `[Pasted text #N +M lines]`: it measures a paste with LF
 *  line endings and each tab as 2 spaces. */
export function cursorCollapsesPaste(prompt: string): boolean {
  // Why a prefix: CRLF at most halves the length, so this much of a huge prompt decides it.
  const measured = prompt.slice(0, 2 * (CURSOR_PASTE_COLLAPSE_OVER_CHARS + 1))
  return (
    sanitizeAgentPromptText(measured).replace(/\r\n?/g, '\n').replace(/\t/g, '  ').length >
    CURSOR_PASTE_COLLAPSE_OVER_CHARS
  )
}

/** Whether the composer's typed text is exactly `prompt`: proof its paste landed. Spacing the
 *  projection can't vouch for, such as trailing whitespace, fails it and keeps the wait. With
 *  `wrapColumns`, a row break after a row the composer filled reads as the prompt's space there
 *  (or nothing, mid-word); a newline in the prompt still has to show as one (#62583). */
export function isCompleteAgentPromptDraft(
  draft: string | null | undefined,
  prompt: string,
  wrapColumns?: number
): boolean {
  if (!draft) {
    return false
  }
  const lineEndings = (text: string): string => text.replace(/\r\n?/g, '\n')
  const expected = lineEndings(sanitizeAgentPromptText(prompt))
  const typed = lineEndings(draft)
  if (typed === expected || wrapColumns === undefined) {
    return typed === expected
  }
  const [firstRow, ...nextRows] = typed.split('\n')
  if (!expected.startsWith(firstRow)) {
    return false
  }
  let end = firstRow.length
  let previousRow = firstRow
  for (const row of nextRows) {
    const next = expected[end]
    if (next !== '\n') {
      // Why: the composer wraps at a space and splits only a word too long for a row, so its own
      // wrap is a break where what follows could not have fit on the row before it.
      const carried = next === ' ' ? ` ${/^\S*/.exec(row)?.[0] ?? ''}` : ([...row][0] ?? '')
      if (
        next === undefined ||
        terminalDisplayWidth(previousRow) + terminalDisplayWidth(carried) <= wrapColumns
      ) {
        return false
      }
    }
    end += next === '\n' || next === ' ' ? 1 : 0
    if (!expected.startsWith(row, end)) {
      return false
    }
    end += row.length
    previousRow = row
  }
  return end === expected.length
}

// Why drop whitespace: Codex paints its own wraps, which read back as line breaks wherever they
// fall, including mid-word and between CJK characters that have no space there (#51750).
function unspaced(text: string): string {
  return text.replace(/\s+/g, '')
}

/** Whether a draft split around `[Pasted Content N chars]` chips (text, count, text, ...) is
 *  `expected` held: its text in the prompt in order, the chips covering the rest (#47412). */
function isHeldPastedContentDraft(
  parts: string[],
  expected: string,
  absorbedEnters: number
): boolean {
  // Why trim: a wrap or a cut at a space leaves unclear which side holds the space.
  const covers = (gap: string, chars: number): boolean =>
    chars >= [...gap.trim()].length &&
    chars <=
      [...gap].length +
        (gap.split('\n').length - 1) * HELD_PROMPT_EXTRA_CHARS_PER_LINE_FEED +
        absorbedEnters +
        HELD_PROMPT_COUNT_SLACK_CHARS
  let solid = ''
  const solidIndex: number[] = []
  if (parts.some((part, index) => index % 2 === 0 && /\S/.test(part))) {
    for (const word of expected.matchAll(/\S+/g)) {
      solid += word[0]
      for (let offset = 0; offset < word[0].length; offset += 1) {
        solidIndex.push(word.index + offset)
      }
    }
  }
  let gapStart = 0
  let solidStart = 0
  let pastedChars = 0
  for (let index = 0; index < parts.length; index += 2) {
    const text = unspaced(parts[index])
    if (text) {
      const last = index === parts.length - 1
      // Why long text past the last chip: a short one could be the user's own words after the paste.
      if (last && text.length < HELD_PROMPT_TEXT_MIN_CHARS) {
        return false
      }
      let at: number
      if (last) {
        at = solid.endsWith(text) ? solid.length - text.length : -1
      } else {
        at = solid.indexOf(text, solidStart)
      }
      if (at < solidStart) {
        return false
      }
      if (index === 0) {
        // Why: a short head off the prompt's start could be the user's own text.
        if (at > 0 && text.length < HELD_PROMPT_TEXT_MIN_CHARS) {
          return false
        }
      } else if (!covers(expected.slice(gapStart, solidIndex[at]), pastedChars)) {
        return false
      }
      gapStart = solidIndex[at + text.length - 1] + 1
      solidStart = at + text.length
      pastedChars = 0
    }
    // Why a sum: a burst read with a pause flushes as several placeholders.
    pastedChars += Number(parts[index + 1] ?? 0)
  }
  return covers(expected.slice(gapStart), pastedChars)
}

/** Whether Codex's composer shows exactly `prompt`, as the one chip it collapses a long paste into. */
export function isCodexPastedContentChipDraft(
  draft: string | null | undefined,
  prompt: string
): boolean {
  const parts = (draft ?? '').split(PASTED_CONTENT_PLACEHOLDER)
  if (parts.length !== 3 || parts[0].trim() || parts[2].trim()) {
    return false
  }
  // Codex counts code points; its Windows count runs higher, so there the quiet wait still decides.
  const expected = sanitizeAgentPromptText(prompt).replace(/\r\n?/g, '\n')
  return Number(parts[1]) === [...expected].length
}

/** Whether a composer draft is `prompt` still held, as Codex's or OpenCode's paste placeholders,
 *  dsh's `▸ N lines・M chars` fold chip or as text; `absorbedEnters` is how many Enters may have joined the paste as newlines. */
export function isHeldAgentPromptDraft(
  draft: string | undefined,
  prompt: string,
  absorbedEnters: number,
  agent?: TerminalAgent | null
): boolean {
  if (!draft) {
    return false
  }
  const trimmedDraft = draft.trim()
  const openCodeLines = OPENCODE_PASTED_LINES_PLACEHOLDER.exec(trimmedDraft)?.[1]
  if (openCodeLines !== undefined) {
    return Number(openCodeLines) === countAgentTuiInputLines(openCodePasteText(prompt))
  }
  // Why not Cursor: its chip counts lines, so Claude's break count would match a paste one line shorter.
  if (agent !== 'cursor' && isClaudePastedTextChipDraft(trimmedDraft, prompt)) {
    return true
  }
  const expected = sanitizeAgentPromptText(prompt).replace(/\r\n?/g, '\n')
  const pastedLines =
    COPILOT_PASTED_LINES_PLACEHOLDER.exec(trimmedDraft)?.[1] ??
    PASTED_TEXT_LINES_PLACEHOLDER.exec(trimmedDraft)?.[1]
  if (pastedLines !== undefined) {
    const shownLines = Number(pastedLines)
    const rawLines = countAgentTuiInputLines(expected)
    // Why: Cursor keeps trailing newlines, so a lower count is another paste.
    if (agent === 'cursor') {
      return shownLines === rawLines
    }
    const trimmedLines = countAgentTuiInputLines(expected.replace(/\n+$/, ''))
    return shownLines >= trimmedLines && shownLines <= rawLines
  }
  const pastedChars = PASTED_CHARS_PLACEHOLDER.exec(trimmedDraft)?.[1]
  if (pastedChars !== undefined) {
    const shownChars = Number(pastedChars)
    return (
      shownChars >= [...expected.trim()].length &&
      shownChars <= [...expected].length + HELD_PROMPT_COUNT_SLACK_CHARS
    )
  }
  const dshFold = DSH_PASTE_FOLD_CHIP.exec(trimmedDraft)
  if (dshFold) {
    // Why 8 spaces: dsh expands a pasted tab; it counts UTF-16 units, as String#length does.
    const pasted = expected.replace(/\t/g, '        ')
    return (
      Number(dshFold[1]) === pasted.split('\n').length &&
      Math.abs(Number(dshFold[2]) - pasted.length) <= HELD_PROMPT_COUNT_SLACK_CHARS
    )
  }
  const parts = draft.split(PASTED_CONTENT_PLACEHOLDER)
  if (parts.length > 1) {
    return isHeldPastedContentDraft(parts, expected, absorbedEnters)
  }
  const shown = unspaced(draft)
  const wanted = unspaced(expected)
  // Why a long tail only: a scrolled composer shows the paste's end; a short or inner fragment
  // could be the user's own text that recurs in the prompt.
  return shown === wanted || (shown.length >= HELD_PROMPT_TEXT_MIN_CHARS && wanted.endsWith(shown))
}

export type AgentPromptSubmitDelayOptions = {
  lineSettleMsPerLine?: number
  lineCount?: number
}

/** Without a settlement signal, wait for ingest plus child settle; never cap the delay or Enter can race a large paste. */
export function getAgentPromptSubmitDelayMs(
  platform: NodeJS.Platform,
  byteLength: number,
  options: AgentPromptSubmitDelayOptions = {}
): number {
  const lineCount = Math.max(1, options.lineCount ?? 1)
  const lineSettleMsPerLine = options.lineSettleMsPerLine ?? 0
  const lineSettleMs = lineSettleMsPerLine > 0 ? lineCount * lineSettleMsPerLine : 0
  return (
    AGENT_PROMPT_SUBMIT_SETTLE_MS + getTerminalPasteIngestMs(platform, byteLength) + lineSettleMs
  )
}

export function resolveAgentPromptSubmitDelayForAgent(
  platform: NodeJS.Platform,
  prompt: string,
  agent: TerminalAgent | null | undefined
): number {
  const config = isTuiAgent(agent) ? TUI_AGENT_CONFIG[agent] : undefined
  return getAgentPromptSubmitDelayMs(
    platform,
    Buffer.byteLength(buildAgentPromptPasteBytes(prompt), 'utf8'),
    {
      lineSettleMsPerLine: config?.submitLineSettleMsPerLine,
      lineCount: countAgentTuiInputLines(prompt)
    }
  )
}

/** `leadLine` is typed, not pasted; folded to one line so it cannot submit. */
export function buildAgentPromptPasteBytes(prompt: string, leadLine?: string): string {
  // oxlint-disable-next-line no-control-regex -- the lead must type no C0 control or DEL.
  const lead = leadLine ? `${leadLine.replace(/[\x00-\x1f\x7f]+/g, ' ')} ` : ''
  return `${lead}${AGENT_PROMPT_BRACKETED_PASTE_START}${sanitizeAgentPromptText(prompt)}${AGENT_PROMPT_BRACKETED_PASTE_END}`
}
