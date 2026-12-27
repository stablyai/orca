// Render main-push lint results as one-line log text and bounded Markdown; paths and tool output are untrusted.
// GitHub rejects step summaries over 1 MiB, so each section has a byte budget and says what it left out.
import { createHash } from 'node:crypto'

const FAILURE_TABLE_BYTES = 384 * 1024
const ATTRIBUTION_TABLE_BYTES = 192 * 1024
const MAX_CELL_CHARS = 500
const MAX_EXCERPT_CHARS = 2_000
export const MAX_LOG_LINE_CHARS = 1_000
const MAX_INCOMPLETE_SHOWN = 5
const MAX_PATHS_SHOWN = 10
const MAX_LISTED = 10
const MAX_PATH_CHARS = 128
const MAX_ATTRIBUTION_PATH_CHARS = 2_000

// The same raw name gets the same label in the log, the diagnostics and the attribution table.
function pathId(file) {
  return createHash('sha256').update(file).digest('hex').slice(0, 12)
}

export function clipMiddle(text, limit) {
  if (text.length <= limit) {
    return text
  }
  const tail = Math.floor((limit - 1) / 2)
  const start = text.slice(0, limit - tail - 1)
  const end = text.slice(-tail)
  // A cut through a surrogate pair should not leave an invalid code unit in the report.
  return `${start.isWellFormed() ? start : start.slice(0, -1)}…${end.isWellFormed() ? end : end.slice(1)}`
}

export function reportPath(file, limit = MAX_PATH_CHARS) {
  if (file.length <= limit) {
    return file
  }
  const id = ` [${pathId(file)}]`
  return clipMiddle(file, limit - id.length) + id
}

// A path gets a larger field here, where it cannot crowd out a diagnostic or its coordinates.
function attributionPath(file) {
  if (file.length <= MAX_PATH_CHARS) {
    return markdownCode(file)
  }
  const label = clipMiddle(`[${pathId(file)}] ${file}`, MAX_ATTRIBUTION_PATH_CHARS)
  return `<code>${markdownText(label, MAX_ATTRIBUTION_PATH_CHARS)}</code>`
}

export function truncate(value, maxChars) {
  return value.length > maxChars
    ? `${value.slice(0, maxChars)}… (${value.length - maxChars} more characters)`
    : value
}

// One line, with control characters shown as \uXXXX, so a value can never start a new log line or workflow command.
export function visibleText(value) {
  // oxlint-disable-next-line no-control-regex -- control characters are exactly what this escapes.
  return String(value).replace(/[\\\u0000-\u001f\u007f\u2028\u2029]/g, (char) =>
    char === '\\' ? '\\\\' : `\\u${char.charCodeAt(0).toString(16).padStart(4, '0')}`
  )
}

// ASCII punctuation becomes numeric entities, so no character can open Markdown, HTML or a table cell.
export function markdownText(value, limit = MAX_CELL_CHARS) {
  return visibleText(truncate(String(value), limit)).replace(
    /[!-,:-@[-`{-~]/g,
    (char) => `&#${char.charCodeAt(0)};`
  )
}

export function markdownCode(value) {
  return `<code>${markdownText(value)}</code>`
}

// Inside <pre> Markdown is off; escaping <, > and & keeps tool output from closing the block.
function preformatted(value) {
  const text = truncate(value.trim(), MAX_EXCERPT_CHARS)
  return `<pre>\n${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}\n</pre>`
}

export function describeLocation(diagnostic) {
  if (!diagnostic.file) {
    return '(no file)'
  }
  const where = `${reportPath(diagnostic.file)}:${diagnostic.line}:${diagnostic.col}`
  // The notice comes first, so a long path or message cut later never takes it with it.
  const notice = pathNotice(diagnostic)
  return notice ? `${notice} ${where}` : where
}

// Why a printed path may not name the tracked file: oxlint printed a name that more than one tracked file could
// have produced, or the tracked files could not be read to check it.
export function pathNotice(diagnostic) {
  if (diagnostic.ambiguous) {
    const candidates = diagnostic.ambiguous.slice(0, 2).map((file) => reportPath(file))
    const more = diagnostic.ambiguous.length - candidates.length
    return `[path uncertain: ${candidates.join(' or ')}${more > 0 ? ` or ${more} more` : ''}]`
  }
  return diagnostic.unverified ? '[path unverified: tracked files could not be read]' : ''
}

// The runner reads a line that starts with `::` or contains `##[` as a workflow command, so a path
// such as `::stop-commands::x.ts` must not reach the log as one.
export function logText(value, maxChars = Number.POSITIVE_INFINITY) {
  return visibleText(truncate(String(value), maxChars))
    .replace(/^( *):/, (_, spaces) => `${spaces}\\u003a`)
    .replaceAll('##[', '##\\u005b')
}

export function logLine(diagnostic, maxChars = MAX_LOG_LINE_CHARS) {
  return logText(
    `${describeLocation(diagnostic)} ${diagnostic.rule} ${diagnostic.message}`,
    maxChars
  )
}

// Escape a value for the data part of a workflow command (`::error ...::<data>`).
export function escapeAnnotationData(value) {
  return String(value).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
}

export function escapeAnnotationProperty(value) {
  return escapeAnnotationData(value).replaceAll(':', '%3A').replaceAll(',', '%2C')
}

// Render rows only until the byte budget is spent, so a huge failure costs no more than the rows shown.
function boundedRows(items, renderRow, maxBytes) {
  const shown = []
  let bytes = 0
  for (const item of items) {
    const row = renderRow(item)
    bytes += Buffer.byteLength(row) + 1
    if (bytes > maxBytes) {
      break
    }
    shown.push(row)
  }
  return { shown, omitted: items.length - shown.length }
}

// Where the log stops, so an omission note never points at rows the log also left out.
function logNote(total, logged, noun) {
  if (logged === 0) {
    return `the step log lists none of the ${total}`
  }
  return logged >= total
    ? `the step log lists every ${noun}`
    : `the step log lists the first ${logged} of ${total}`
}

// At most MAX_LISTED items, then a count of the rest, so a long list cannot crowd out the result tables.
function listed(items, render) {
  const shown = items.slice(0, MAX_LISTED).map(render).join('; ')
  return items.length > MAX_LISTED ? `${shown}; and ${items.length - MAX_LISTED} more` : shown
}

// A run oxlint started but did not finish, or paths it never received (not run, or not passable as UTF-8).
export function incompleteHeading(batch) {
  if (batch.ran === false) {
    return `${batch.files.length} path(s) were not linted`
  }
  return batch.partial
    ? `oxlint did not finish ${batch.files.length} path(s), after reporting some errors`
    : `oxlint did not finish ${batch.files.length} path(s)`
}

// oxlint counts a file once per way it reached it, so a touched file named inside a walked directory can count
// twice; and past the repeat-key limit, an error two runs both reported can count twice.
export function countCaveat({ overlap = [], repeatsUncertain = false }) {
  const notes = [
    overlap.length > 0
      ? `up to ${overlap.length} touched file(s) named inside a walked directory may be counted twice`
      : '',
    repeatsUncertain ? 'the error count may include errors two runs both reported' : ''
  ].filter(Boolean)
  return notes.length > 0 ? ` (${notes.join('; ')})` : ''
}

function coverageLine({ candidates, dirs, linted, incomplete, overlap, repeatsUncertain }) {
  const walked =
    dirs.length > 0
      ? `, plus every lintable file under ${listed(dirs, (dir) => markdownCode(reportPath(dir)))}`
      : ''
  const count = (ran) =>
    incomplete
      .filter((batch) => (batch.ran !== false) === ran)
      .reduce((total, batch) => total + batch.files.length, 0)
  const unfinished = count(true)
  const unsent = count(false)
  const gaps = [
    unfinished > 0 ? `${unfinished} path(s) were in oxlint runs that did not finish` : '',
    unsent > 0 ? `${unsent} path(s) never reached oxlint` : ''
  ].filter(Boolean)
  const partial = gaps.length > 0 ? `; ${gaps.join(' and ')}, so coverage is incomplete` : ''
  // oxlint does not say which explicit paths it excluded or why, so neither does this.
  const excluded =
    dirs.length === 0 && unfinished + unsent === 0 && linted < candidates
      ? ` oxlint excluded the other ${candidates - linted} itself.`
      : ''
  const caveat = countCaveat({ overlap, repeatsUncertain })
  return `Planned: ${candidates} changed candidate file(s)${walked}. oxlint reported linting ${linted} file(s)${caveat}${partial}.${excluded}`
}

function policyLine(policies) {
  return policies.length > 0
    ? `Lint policy changed, so the plan includes its whole scope: ${listed(
        policies,
        // The unreadable status leads each cause, which markdownText may cut.
        (policy) =>
          `${policy.unreadable?.length > 0 ? markdownText(`[${policy.unreadable.length} unreadable input(s)] `) : ''}${markdownText(clipMiddle(policy.why, MAX_CELL_CHARS))}`
      )}.`
    : ''
}

export function renderLintSummary({
  range,
  scope,
  candidates,
  dirs = [],
  policies = [],
  linted,
  diagnostics,
  incomplete,
  // All errors oxlint reported; `diagnostics` holds the ones kept, which can be fewer.
  errorCount = diagnostics.length,
  loggedDiagnostics = diagnostics.length,
  loggedIncomplete = incomplete.length,
  overlap = [],
  repeatsUncertain = false
}) {
  const header = [
    `Range ${markdownCode(range)}: ${scope}. ${coverageLine({ candidates, dirs, linted, incomplete, overlap, repeatsUncertain })}`,
    policyLine(policies)
  ]
    .filter(Boolean)
    .join('\n\n')
  if (errorCount === 0 && incomplete.length === 0) {
    return `### Main-push lint passed\n\n${header}\n`
  }
  const lines = ['### Main-push lint failed', '', header, '']
  if (errorCount > 0) {
    const { shown, omitted } = boundedRows(
      diagnostics,
      (diagnostic) =>
        `| ${markdownCode(describeLocation(diagnostic))} | ${markdownCode(diagnostic.rule)} | ${markdownText(diagnostic.message)} |`,
      FAILURE_TABLE_BYTES
    )
    lines.push(
      `${errorCount} oxlint error(s). PR checks lint against an older main, so a merge can cross a limit there; fix it on main.`,
      '',
      '| Location | Rule | Message |',
      '| --- | --- | --- |',
      ...shown,
      ''
    )
    const unshown = omitted + errorCount - diagnostics.length
    if (unshown > 0) {
      lines.push(
        `${unshown} more error(s) are not shown here; ${logNote(errorCount, loggedDiagnostics, 'error')}.`,
        ''
      )
    }
  }
  for (const batch of incomplete.slice(0, MAX_INCOMPLETE_SHOWN)) {
    const paths = batch.files
      .slice(0, MAX_PATHS_SHOWN)
      .map((file) => markdownCode(reportPath(file)))
      .join(', ')
    const more =
      batch.files.length > MAX_PATHS_SHOWN
        ? ` and ${batch.files.length - MAX_PATHS_SHOWN} more`
        : ''
    lines.push(
      `#### ${incompleteHeading(batch)} (${markdownText(batch.reason)}): ${paths}${more}`,
      '',
      preformatted(batch.output || '(no output)'),
      ''
    )
  }
  if (incomplete.length > MAX_INCOMPLETE_SHOWN) {
    lines.push(
      `${incomplete.length - MAX_INCOMPLETE_SHOWN} more group(s) of unlinted paths are not shown here; ${logNote(incomplete.length, loggedIncomplete, 'group')}.`,
      ''
    )
  }
  return lines.join('\n')
}

export function renderAttributionSummary(rows, { noun = 'this push', logged = rows.length } = {}) {
  const { shown, omitted } = boundedRows(
    rows,
    ({ file, description }) => `| ${attributionPath(file)} | ${markdownText(description)} |`,
    ATTRIBUTION_TABLE_BYTES
  )
  return [
    `#### Commits in ${noun} that changed each failing file`,
    '',
    `Newest first. The error may predate them if the file already failed before ${noun}; older revisions are not linted.`,
    '',
    `| File | Changed in ${noun} by |`,
    '| --- | --- |',
    ...shown,
    '',
    ...(omitted > 0
      ? [`${omitted} more file(s) are not shown here; ${logNote(rows.length, logged, 'file')}.`, '']
      : [])
  ].join('\n')
}
