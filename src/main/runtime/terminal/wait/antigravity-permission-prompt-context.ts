/** Extracts redacted tool, detail, reason, and wrap/clipping signals from an Antigravity prompt body. */
import { isAntigravityComposerRule } from '../../../../shared/terminal/input/antigravity-composer'
import type { RuntimeTerminalRowMetadata } from '../../../../shared/terminal/runtime/runtime-terminal-contracts'
import { ellipsizeCodeUnits } from '../../../../shared/text/surrogate-safe-text-slice'
import {
  buildSoftWrappedLogicalLines,
  replaceWrappedDispatchCapabilities
} from '../../orchestration/terminal-authority/views/worker-terminal-redaction'

const REASON_LINE_RE = /^Reason:\s*(.+)$/i
const SAFETY_CHECK_REASON_RE = /^Reason:\s*the auto-run safety check did not complete\s*$/i
const LEAD_IN_LINE_RE =
  /^(?:Requesting permission for:|Requested Permission(?:\s*\(Editable\))?:)$/i
const OPENING_BODY_LINE_RE =
  /^(?:Requesting permission for:|Requested Permission(?:\s*\(Editable\))?:|(?:Edit|New file):\s+\S)/i
// Why String.raw: the orcad bundle must stay ASCII, and oxfmt unescapes \uXXXX in regex literals.
const TOOL_HEADER_SKIP_RE = new RegExp(String.raw`^[\u25CF\u25CB\u2514\u23BF>\u276F]`)

const MAX_SCAN_LINES = 40
const MAX_DETAIL_LINES_WITHOUT_RULE = 12
const SUMMARY_DETAIL_MAX_CHARS = 2_000

function isUnindented(rawLine: string | undefined): boolean {
  return rawLine !== undefined && !/^\s/.test(rawLine)
}

export function nonBlankPromptRows(
  lines: readonly string[],
  tailRows?: readonly RuntimeTerminalRowMetadata[]
): { raw: string[]; trimmed: string[]; rows?: RuntimeTerminalRowMetadata[] } {
  const hasRows = tailRows !== undefined && tailRows.length === lines.length
  const raw: string[] = []
  const trimmed: string[] = []
  const rows: RuntimeTerminalRowMetadata[] = []
  let previous = -2
  for (let i = 0; i < lines.length; i += 1) {
    const clean = lines[i].trim()
    if (clean.length === 0) {
      continue
    }
    raw.push(lines[i])
    trimmed.push(clean)
    if (hasRows) {
      rows.push({
        wrapped: raw.length > 1 && i === previous + 1 && tailRows[i].wrapped,
        trailingSpaces: tailRows[i].trailingSpaces
      })
    }
    previous = i
  }
  return hasRows ? { raw, trimmed, rows } : { raw, trimmed }
}

export function extractAntigravityPromptContext(
  rows: readonly string[],
  rawRows: readonly string[],
  questionIndex: number,
  rowMeta?: readonly RuntimeTerminalRowMetadata[]
): {
  tool?: string
  detail: string | null
  fullContext: string
  reason: string | null
  startUnsure: boolean
} {
  const lastRuleIndex = rows
    .slice(0, questionIndex)
    .findLastIndex((line) => isAntigravityComposerRule(line))
  // A requested command can print a rule of its own, hiding the lines above it from the summary.
  const openingIndex = rows.findIndex(
    (line, index) =>
      index < lastRuleIndex &&
      isAntigravityComposerRule(line) &&
      LEAD_IN_LINE_RE.test(rows[index + 1])
  )
  const ruleIndex = openingIndex !== -1 ? openingIndex : lastRuleIndex
  const overScanWindow = ruleIndex !== -1 && questionIndex - ruleIndex > MAX_SCAN_LINES
  const headerCandidate = ruleIndex > 0 && !overScanWindow ? rows[ruleIndex - 1] : undefined
  const tool =
    headerCandidate &&
    headerCandidate.length <= 40 &&
    !TOOL_HEADER_SKIP_RE.test(headerCandidate) &&
    !isAntigravityComposerRule(headerCandidate)
      ? headerCandidate
      : undefined
  // An embedded rule inside a clipped command cannot establish where the prompt began.
  const bodyRows = rows.slice(ruleIndex + 1, questionIndex)
  const commandOpenings = rows.filter(
    (line, index) =>
      index < questionIndex - 1 &&
      line === 'Command' &&
      isUnindented(rawRows[index]) &&
      HORIZONTAL_RULE_RE.test(rows[index + 1] ?? '')
  ).length
  const safetyCheckOpening =
    tool === 'Command' &&
    commandOpenings === 1 &&
    bodyRows.length >= 2 &&
    SAFETY_CHECK_REASON_RE.test(bodyRows.at(-1) ?? '') &&
    !bodyRows.some((line) => HORIZONTAL_RULE_RE.test(line)) &&
    isUnindented(rawRows[questionIndex - 1])
  const hasVerifiedOpening =
    ruleIndex > 0 &&
    !overScanWindow &&
    tool !== undefined &&
    ruleIndex + 1 < questionIndex &&
    (OPENING_BODY_LINE_RE.test(rows[ruleIndex + 1]) || safetyCheckOpening) &&
    isUnindented(rawRows[ruleIndex - 1]) &&
    isUnindented(rawRows[ruleIndex]) &&
    isUnindented(rawRows[ruleIndex + 1])
  const bodyStart = hasVerifiedOpening
    ? ruleIndex + 1
    : Math.max(0, questionIndex - MAX_DETAIL_LINES_WITHOUT_RULE)
  const clippedStart = !hasVerifiedOpening && bodyStart > 0
  const fullContext = rows.slice(hasVerifiedOpening ? ruleIndex + 1 : 0, questionIndex).join('\n')
  // Join soft-wrapped rows and mask from row 0 before slicing the body window so tokens straddling
  // `bodyStart` or `Reason:` continuations are redacted whole without pulling commands into `reason`.
  const logical = buildSoftWrappedLogicalLines(
    rawRows.slice(0, questionIndex),
    rowMeta?.slice(0, questionIndex)
  )
  const windowStart = logical.findIndex((line) => line.endRow >= bodyStart)
  let bodyStartOffset = 0
  if (windowStart > 0) {
    for (let i = 0; i < windowStart; i += 1) {
      bodyStartOffset += logical[i].text.length + 1
    }
  }
  const { value: maskedAll, wrapped } = replaceWrappedDispatchCapabilities(
    logical.map((line) => line.text).join('\n'),
    bodyStartOffset
  )
  const maskedLines = maskedAll.split('\n')
  let reason: string | null = null
  const detailLines: string[] = []
  for (let i = windowStart === -1 ? logical.length : windowStart; i < maskedLines.length; i += 1) {
    const clean = maskedLines[i].trim()
    if (clean.length === 0) {
      continue
    }
    const reasonMatch = REASON_LINE_RE.exec(clean)
    if (reasonMatch) {
      reason = reason ? `${reason} ${reasonMatch[1].trim()}` : reasonMatch[1].trim()
      continue
    }
    if (LEAD_IN_LINE_RE.test(clean)) {
      continue
    }
    detailLines.push(clean)
  }
  const rawDetail = detailLines.join('\n').trim()
  const truncatedChars = rawDetail.length > SUMMARY_DETAIL_MAX_CHARS
  const boundedDetail =
    rawDetail.length === 0 ? null : ellipsizeCodeUnits(rawDetail, SUMMARY_DETAIL_MAX_CHARS)
  const detail = boundedDetail && clippedStart ? `\u2026\n${boundedDetail}` : boundedDetail
  const startUnsure = openingIndex !== -1 || !hasVerifiedOpening || truncatedChars || wrapped
  return {
    ...(tool ? { tool: replaceWrappedDispatchCapabilities(tool).value } : {}),
    detail,
    fullContext,
    reason,
    startUnsure
  }
}
