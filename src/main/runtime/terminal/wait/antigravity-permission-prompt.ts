/** Parses Antigravity CLI's interactive tool confirmation dialog from a caught-up terminal screen. */
import { createHash } from 'node:crypto'

// Why String.raw: the orcad bundle must stay ASCII, and oxfmt unescapes \uXXXX in regex literals.
const HORIZONTAL_RULE_RE = new RegExp(String.raw`^\u2500{8,}$`)
const OPTION_LINE_RE = new RegExp(String.raw`^([>\u276F]\s+)?([1-9])\.\s+(.+)$`)
const FOOTER_HINT_RE = new RegExp(String.raw`\u2191\/\u2193|esc to cancel|enter\s+confirm`, 'i')
const IDLE_COMPOSER_HINT_RE = /^\? for shortcuts|^>$/i
const REASON_LINE_RE = /^Reason:\s*(.+)$/i
const LEAD_IN_LINE_RE =
  /^(?:Requesting permission for:|Requested Permission(?:\s*\(Editable\))?:)$/i
const OPENING_BODY_LINE_RE =
  /^(?:Requesting permission for:|Requested Permission(?:\s*\(Editable\))?:|(?:Edit|New file):\s+\S)/i
const TOOL_HEADER_SKIP_RE = new RegExp(String.raw`^[\u25CF\u25CB\u2514\u23BF>\u276F]`)
const LEADING_NON_ASCII_RE = /^[^\x20-\x7e]+\s*/
const DECLINED_LINE_RE = /User declined the tool call/i

const MAX_SCAN_LINES = 40
const MAX_FOOTER_LINES = 5
const MAX_WRAP_LINES_PER_OPTION = 4
const MAX_DETAIL_LINES_WITHOUT_RULE = 12
const SUMMARY_DETAIL_MAX_CHARS = 2_000
const DECLINED_TAIL_LINES = 10

const PERMISSION_QUESTION_RE =
  /^(?:Run this command\?|Allow sandbox bypass for command execution\?|Allow access to this URL\?|Allow access to this file\?|Allow creation of this file\?|Allow calling this tool\?|Accept this file edit\?|Grant requested permission\?|Allow administrator elevation\?|Allow remote debugging\?)$/i

// Exact single-use labels emitted by agy's ToolConfirmationModel. Never match standing ("always")
// rules, Auto mode switches, or free-form follow-up ("and tell ...") choices.
// Elevation outlives the request it was asked for, so only a person grants it, whatever its label.
const ELEVATION_QUESTION_RE = /^Allow administrator elevation\?$/i

const ALLOW_ONCE_LABELS = new Set([
  'yes, run command',
  'yes, allow access',
  'yes, allow creation',
  'yes, allow tool call',
  'yes, accept this change',
  'yes, grant permission',
  'yes, approve',
  'yes, proceed'
])

const REFUSE_ONCE_LABELS = new Set([
  'no, cancel',
  'no, deny',
  'no, deny access',
  'no, deny creation',
  'no, deny permission',
  'no, deny tool call',
  'no, reject this change'
])

export type AntigravityPermissionOption = {
  /** Single digit key ('1'..'9') that selects and submits this option in agy. */
  key: string
  /** Visible option label without cursor or number prefix. */
  label: string
}

export type AntigravityPermissionPrompt = {
  title: string
  tool?: string
  detail: string | null
  reason: string | null
  /** Distinguishes this prompt instance from a later prompt on the same pane. */
  fingerprint: string
  allow: AntigravityPermissionOption | null
  deny: AntigravityPermissionOption | null
}

type ParsedOption = AntigravityPermissionOption & { cursored: boolean }

function nonBlankRows(lines: readonly string[]): { raw: string[]; trimmed: string[] } {
  const raw: string[] = []
  const trimmed: string[] = []
  for (const line of lines) {
    const clean = line.trim()
    if (clean.length > 0) {
      raw.push(line)
      trimmed.push(clean)
    }
  }
  return { raw, trimmed }
}

function isUnindented(rawLine: string | undefined): boolean {
  return rawLine !== undefined && !/^\s/.test(rawLine)
}

function normalizeLabel(text: string): string {
  return text.trim().replace(/\s+/g, ' ').toLowerCase()
}

function uniqueOption(
  options: readonly ParsedOption[],
  labels: ReadonlySet<string>
): AntigravityPermissionOption | null {
  const matches = options.filter((option) => labels.has(normalizeLabel(option.label)))
  return matches.length === 1 ? { key: matches[0].key, label: matches[0].label } : null
}

function parseOptionBlock(
  rows: readonly string[],
  lastOptionIndex: number,
  footerStartIndex: number
): { firstOptionIndex: number; options: ParsedOption[] } | null {
  const entries: { index: number; number: number; cursored: boolean; text: string }[] = []
  let cursor = lastOptionIndex
  let wrapCount = 0
  while (cursor >= 0) {
    const row = rows[cursor]
    const match = OPTION_LINE_RE.exec(row)
    if (match) {
      const number = Number(match[2])
      entries.push({
        index: cursor,
        number,
        cursored: Boolean(match[1]),
        text: match[3].trim()
      })
      wrapCount = 0
      if (number === 1) {
        break
      }
      cursor -= 1
      continue
    }
    if (
      entries.length === 0 ||
      HORIZONTAL_RULE_RE.test(row) ||
      wrapCount >= MAX_WRAP_LINES_PER_OPTION
    ) {
      return null
    }
    wrapCount += 1
    cursor -= 1
  }
  if (entries.length < 2) {
    return null
  }
  entries.reverse()
  // Require contiguous numbering 1..N with exactly one cursored row so scrollback never matches.
  let cursoredCount = 0
  const options: ParsedOption[] = []
  for (let i = 0; i < entries.length; i += 1) {
    const entry = entries[i]
    if (entry.number !== i + 1) {
      return null
    }
    if (entry.cursored) {
      cursoredCount += 1
    }
    const nextStart = i + 1 < entries.length ? entries[i + 1].index : footerStartIndex
    const wrapped = rows.slice(entry.index + 1, nextStart)
    const label = [entry.text, ...wrapped].join(' ').replace(/\s+/g, ' ').trim()
    options.push({ key: String(entry.number), label, cursored: entry.cursored })
  }
  if (cursoredCount !== 1) {
    return null
  }
  return { firstOptionIndex: entries[0].index, options }
}

function extractContext(
  rows: readonly string[],
  rawRows: readonly string[],
  questionIndex: number
): {
  tool?: string
  detail: string | null
  fullContext: string
  reason: string | null
  startUnsure: boolean
} {
  const lastRuleIndex = rows
    .slice(0, questionIndex)
    .findLastIndex((line) => HORIZONTAL_RULE_RE.test(line))
  // A requested command can print a rule of its own, hiding the lines above it from the summary.
  const openingIndex = rows.findIndex(
    (line, index) =>
      index < lastRuleIndex &&
      HORIZONTAL_RULE_RE.test(line) &&
      LEAD_IN_LINE_RE.test(rows[index + 1])
  )
  const ruleIndex = openingIndex !== -1 ? openingIndex : lastRuleIndex
  const overScanWindow = ruleIndex !== -1 && questionIndex - ruleIndex > MAX_SCAN_LINES
  const headerCandidate = ruleIndex > 0 && !overScanWindow ? rows[ruleIndex - 1] : undefined
  const tool =
    headerCandidate &&
    headerCandidate.length <= 40 &&
    !TOOL_HEADER_SKIP_RE.test(headerCandidate) &&
    !HORIZONTAL_RULE_RE.test(headerCandidate)
      ? headerCandidate
      : undefined
  // An embedded rule inside a clipped command cannot establish where the prompt began.
  const hasVerifiedOpening =
    ruleIndex > 0 &&
    !overScanWindow &&
    tool !== undefined &&
    ruleIndex + 1 < questionIndex &&
    OPENING_BODY_LINE_RE.test(rows[ruleIndex + 1]) &&
    isUnindented(rawRows[ruleIndex - 1]) &&
    isUnindented(rawRows[ruleIndex]) &&
    isUnindented(rawRows[ruleIndex + 1])
  const bodyStart = hasVerifiedOpening
    ? ruleIndex + 1
    : Math.max(0, questionIndex - MAX_DETAIL_LINES_WITHOUT_RULE)
  const clippedStart = !hasVerifiedOpening && bodyStart > 0
  const bodyLines = rows.slice(bodyStart, questionIndex)
  const fullContext = rows.slice(hasVerifiedOpening ? ruleIndex + 1 : 0, questionIndex).join('\n')
  let reason: string | null = null
  const detailLines: string[] = []
  for (const line of bodyLines) {
    const reasonMatch = REASON_LINE_RE.exec(line)
    if (reasonMatch) {
      reason = reason ? `${reason} ${reasonMatch[1].trim()}` : reasonMatch[1].trim()
      continue
    }
    if (LEAD_IN_LINE_RE.test(line)) {
      continue
    }
    detailLines.push(line)
  }
  const rawDetail = detailLines.join('\n').trim()
  const truncatedChars = rawDetail.length > SUMMARY_DETAIL_MAX_CHARS
  const boundedDetail =
    rawDetail.length === 0
      ? null
      : truncatedChars
        ? `${rawDetail.slice(0, SUMMARY_DETAIL_MAX_CHARS)}\u2026`
        : rawDetail
  const detail = boundedDetail && clippedStart ? `\u2026\n${boundedDetail}` : boundedDetail
  const startUnsure = openingIndex !== -1 || !hasVerifiedOpening || truncatedChars
  return { ...(tool ? { tool } : {}), detail, fullContext, reason, startUnsure }
}

/** Parses an active Antigravity permission prompt at the bottom of the screen, or null if absent. */
export function parseAntigravityPermissionPrompt(
  lines: readonly string[]
): AntigravityPermissionPrompt | null {
  const { raw: rawRows, trimmed: rows } = nonBlankRows(lines)
  if (rows.length < 4) {
    return null
  }
  // Find the last numbered option near the bottom, leaving room only for agy's confirmation footer.
  let lastOptionIndex = -1
  const minOptionIndex = Math.max(0, rows.length - 1 - MAX_FOOTER_LINES)
  for (let i = rows.length - 1; i >= minOptionIndex; i -= 1) {
    if (OPTION_LINE_RE.test(rows[i])) {
      lastOptionIndex = i
      break
    }
  }
  if (lastOptionIndex < 2) {
    return null
  }
  const tail = rows.slice(lastOptionIndex + 1)
  const footerOffset = tail.findIndex((line) => FOOTER_HINT_RE.test(line))
  if (
    tail.length === 0 ||
    footerOffset === -1 ||
    footerOffset > MAX_WRAP_LINES_PER_OPTION ||
    tail.some((line) => IDLE_COMPOSER_HINT_RE.test(line) || HORIZONTAL_RULE_RE.test(line))
  ) {
    return null
  }
  const parsed = parseOptionBlock(rows, lastOptionIndex, lastOptionIndex + 1 + footerOffset)
  if (!parsed || parsed.firstOptionIndex < 1) {
    return null
  }
  const questionIndex = parsed.firstOptionIndex - 1
  const title = rows[questionIndex].replace(LEADING_NON_ASCII_RE, '').trim()
  if (!PERMISSION_QUESTION_RE.test(title)) {
    return null
  }
  const { tool, detail, fullContext, reason, startUnsure } = extractContext(
    rows,
    rawRows,
    questionIndex
  )
  // Allowing a request Orca cannot show whole is a person's call, in the worker's terminal.
  const allow =
    startUnsure || ELEVATION_QUESTION_RE.test(title)
      ? null
      : uniqueOption(parsed.options, ALLOW_ONCE_LABELS)
  const deny = uniqueOption(parsed.options, REFUSE_ONCE_LABELS)
  if (!allow && !deny) {
    return null
  }
  const fingerprint = createHash('sha256')
    .update(
      JSON.stringify([
        title,
        fullContext,
        reason,
        parsed.options.map((option) => [option.key, option.label])
      ])
    )
    .digest('hex')
  return {
    title,
    ...(tool ? { tool } : {}),
    detail,
    reason,
    fingerprint,
    allow,
    deny
  }
}

export function showsAntigravityPermissionPrompt(lines: readonly string[]): boolean {
  return parseAntigravityPermissionPrompt(lines) !== null
}

/** True when agy's decline notice sits near the bottom of an idle screen. */
export function antigravityScreenShowsDeclined(lines: readonly string[]): boolean {
  return nonBlankRows(lines)
    .trimmed.slice(-DECLINED_TAIL_LINES)
    .some((line) => DECLINED_LINE_RE.test(line))
}
