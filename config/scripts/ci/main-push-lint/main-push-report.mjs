// Render main-push lint results as one-line log text and bounded Markdown; paths and tool output are untrusted.
// GitHub rejects step summaries over 1 MiB, so each section has a byte budget and says what it left out.
import {
  assignPathId,
  boundEscaped,
  canonicalPathIdentity,
  clipWholeRefs,
  clipWithRefs,
  escapedLength,
  findStandaloneRefSpans,
  formatPathRef,
  formatPolicyWhyWithRefs,
  logText,
  MAX_FULL_PATH_CHARS,
  MAX_INLINE_PATH_CHARS,
  MAX_LOG_LINE_CHARS,
  pathNotice,
  seedRunIds,
  stageIds,
  takeEscapedHead,
  truncate,
  visibleText
} from './main-push-path-refs.mjs'

export {
  assignPathId,
  chunkFullPathForLog,
  clipWholeRefs,
  clipWithRefs,
  escapedLength,
  formatBoundedPathList,
  formatCandidateListWithRefs,
  formatPathRef,
  formatPolicyWhy,
  formatPolicyWhyWithRefs,
  logText,
  MAX_FULL_PATH_CHARS,
  MAX_INLINE_PATH_CHARS,
  MAX_LOG_LINE_CHARS,
  pathId,
  pathNotice,
  pathNoticeWithRefs,
  seedRunIds,
  stageIds,
  truncate,
  visibleText
} from './main-push-path-refs.mjs'

const FAILURE_TABLE_BYTES = 384 * 1024
const ATTRIBUTION_TABLE_BYTES = 192 * 1024
const LONG_PATHS_TABLE_BYTES = 64 * 1024
const MAX_CELL_CHARS = 500
const MAX_NOTICE_CELL_CHARS = MAX_CELL_CHARS - MAX_INLINE_PATH_CHARS - 1
const MAX_EXCERPT_CHARS = 2_000
const MAX_RULE_LOG_CHARS = 120
const MAX_INCOMPLETE_SHOWN = 5
const MAX_PATHS_SHOWN = 10
const MAX_LISTED = 10
const SUMMARY_CAUSE_BUDGET = 440
const MAX_WHY_CHARS = 120
const MAX_POLICY_INPUT_CHARS = 60
const MAX_COMPACT_ATTRIBUTION_CHARS = 70

// ASCII punctuation becomes numeric entities, so no character can open Markdown, HTML or a table cell.
export function markdownText(value, maxChars = MAX_CELL_CHARS) {
  return boundEscaped(visibleText(value), maxChars).replace(
    /[!-,:-@[-`{-~]/g,
    (char) => `&#${char.charCodeAt(0)};`
  )
}

export function markdownCode(value, maxChars = MAX_CELL_CHARS) {
  return `<code>${markdownText(value, maxChars)}</code>`
}

// Inside <pre> Markdown is off; escaping <, > and & keeps tool output from closing the block.
function preformatted(value) {
  const text = truncate(value.trim(), MAX_EXCERPT_CHARS)
  return `<pre>\n${text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')}\n</pre>`
}

export function describeLocation(diagnostic, registry, assignedIds) {
  if (!diagnostic.file) {
    return '(no file)'
  }
  const runIds = seedRunIds(assignedIds, registry)
  const where = `${formatPathRef(diagnostic.file, MAX_INLINE_PATH_CHARS, registry, { assignedIds: runIds })}:${diagnostic.line}:${diagnostic.col}`
  // The notice comes first, and every path ref is escaped-bounded, so `:line:col` and notices never clip.
  const notice = pathNotice(diagnostic, registry, runIds)
  return notice ? `${notice} ${where}` : where
}

export function logLine(diagnostic, maxChars = MAX_LOG_LINE_CHARS, registry, assignedIds) {
  const location = describeLocation(diagnostic, registry, assignedIds)
  const full = `${location} ${diagnostic.rule} ${diagnostic.message}`
  if (escapedLength(full) <= maxChars) {
    return logText(full, maxChars)
  }
  const rule =
    escapedLength(diagnostic.rule) > MAX_RULE_LOG_CHARS
      ? `${takeEscapedHead(diagnostic.rule, MAX_RULE_LOG_CHARS - 1)}…`
      : diagnostic.rule
  return logText(`${location} ${rule} ${diagnostic.message}`, maxChars)
}

// Escape a value for the data part of a workflow command (`::error ...::<data>`).
export function escapeAnnotationData(value) {
  return String(value).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
}

export function escapeAnnotationProperty(value) {
  return escapeAnnotationData(value).replaceAll(':', '%3A').replaceAll(',', '%2C')
}

function resolveRowId(file, assignedIds) {
  return assignPathId(file, undefined, { assignedIds })
}

// Render rows only until the byte budget is spent, committing a row's long paths only when the row is kept.
function boundedRows(items, renderRow, maxBytes, longPaths) {
  const shown = []
  let bytes = 0
  for (const item of items) {
    const rowPaths = longPaths ? new Map() : undefined
    const row = renderRow(item, rowPaths)
    bytes += Buffer.byteLength(row) + 1
    if (bytes > maxBytes) {
      break
    }
    if (rowPaths) {
      for (const [id, fullPath] of rowPaths) {
        longPaths.set(id, fullPath)
      }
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

function listedCount(total) {
  return total > MAX_LISTED
    ? `${MAX_LISTED} of ${total} shown; ${total - MAX_LISTED} more`
    : String(total)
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

function isUnderDir(file, dir) {
  return dir === '.' || file === dir || file.startsWith(`${dir}/`)
}

// Match changedPaths()'s byte display for non-UTF-8 paths so non-ASCII and backslash policy dirs compare cleanly.
function encodeUtf8AsRawDisplay(text) {
  return [...Buffer.from(text, 'utf8')]
    .map((byte) =>
      byte === 0x5c ? '\\\\' : byte < 0x80 ? String.fromCharCode(byte) : `\\x${byte.toString(16)}`
    )
    .join('')
}

function batchTouchesPolicy(batch, policy) {
  const rawDir = policy.dir ?? '.'
  const dir = batch.unpassable && rawDir !== '.' ? encodeUtf8AsRawDisplay(rawDir) : rawDir
  return batch.files.some((file) => isUnderDir(file, dir) || isUnderDir(dir, file))
}

function coverageLines(
  { candidates, dirs, linted, incomplete, overlap, repeatsUncertain },
  longPaths,
  assignedIds
) {
  const plannedDirs =
    dirs.length > 0 ? `, plus every lintable file under ${dirs.length} director(ies)` : ''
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
  const summaryLine = `Planned: ${candidates} changed candidate file(s)${plannedDirs}. oxlint reported linting ${linted} file(s)${caveat}${partial}.${excluded}`
  const dirsLine =
    dirs.length > 0
      ? `Planned directories (${listedCount(dirs.length)}): ${dirs
          .slice(0, MAX_LISTED)
          .map((dir) =>
            markdownCode(formatPathRef(dir, MAX_INLINE_PATH_CHARS, longPaths, { assignedIds }))
          )
          .join('; ')}.`
      : ''
  return { summaryLine, dirsLine }
}

export function unreadableStatus(policy) {
  return policy.unreadable?.length > 0 ? ` [${policy.unreadable.length} unreadable input(s)]` : ''
}

// Why an untouched file was linted, within `budget` escaped characters, and which policy changes that text shows.
// Every count comes first, then each change's input count, unreadable marker, bounded first input with its
// commit-first attribution, and whole-ref clipped cause, so qualifiers and the first SHA always fit whole.
export function planExplanation(
  policies,
  compact,
  noun,
  budget = SUMMARY_CAUSE_BUDGET,
  longPaths,
  assignedIds
) {
  const unreadable = policies.filter((policy) => policy.unreadable?.length > 0).length
  const runIds = seedRunIds(assignedIds, longPaths)
  const entry = (policy, availableBudget) => {
    const { staged: headIds, view: headView } = stageIds(runIds)
    const headPaths = new Map()
    const [first] = policy.paths
    const inputs = `${policy.paths.length} changed input(s)${policy.unreadable?.length > 0 ? ', some unreadable' : ''}`
    const firstRef = first
      ? formatPathRef(first, MAX_POLICY_INPUT_CHARS, headPaths, {
          existing: longPaths,
          assignedIds: headView
        })
      : ''
    const source = first
      ? `${firstRef}: ${clipWholeRefs(compact(first), MAX_COMPACT_ATTRIBUTION_CHARS)}`
      : `no changed input in ${noun} can be named: its inputs cannot be read`
    const head = `[${inputs}] (${source})`
    if (availableBudget < escapedLength(head)) {
      return null
    }
    const entryIds = new Map(headIds)
    const entryPaths = new Map(headPaths)
    const entryRefs = []
    if (headPaths.size > 0) {
      const [[id, fullPath]] = [...headPaths]
      const start = inputs.length + 4
      const end = start + (firstRef.startsWith(`[${id}]`) ? id.length + 2 : id.length)
      entryRefs.push([id, fullPath, start, end])
    }
    const whyBudget = Math.min(
      MAX_WHY_CHARS,
      Math.max(0, availableBudget - escapedLength(head) - 1)
    )
    let why = ''
    if (whyBudget > 0) {
      const { staged: whyIds, view: whyView } = stageIds(headView)
      const builtWhy = formatPolicyWhyWithRefs(policy, MAX_POLICY_INPUT_CHARS, whyView, longPaths)
      const clippedWhy = clipWithRefs(builtWhy.text, whyBudget, builtWhy.refs)
      why = clippedWhy.text
      const whyOffset = head.length + 1
      for (const [id, fullPath, start, end] of clippedWhy.refs) {
        if (whyIds.has(id)) {
          entryIds.set(id, whyIds.get(id))
        }
        entryPaths.set(id, fullPath)
        entryRefs.push([id, fullPath, whyOffset + start, whyOffset + end])
      }
    }
    return { text: why ? `${head} ${why}` : head, entryIds, entryPaths, entryRefs }
  }
  const counts = (shown) =>
    `${policies.length} lint policy change(s) cover it` +
    `${unreadable > 0 ? `, ${unreadable} with unreadable inputs` : ''}; ${shown} shown: `
  const shown = []
  let used = escapedLength(counts(policies.length))
  for (const policy of policies) {
    const remaining = Math.max(0, budget - used - (shown.length > 0 ? 2 : 0))
    const built = entry(policy, shown.length === 0 ? remaining : Number.POSITIVE_INFINITY)
    if (!built) {
      break
    }
    const textLen = escapedLength(built.text)
    if (shown.length > 0 && used + textLen + 2 > budget) {
      break
    }
    for (const [id, key] of built.entryIds) {
      runIds.set(id, key)
    }
    if (longPaths) {
      for (const [id, fullPath] of built.entryPaths) {
        longPaths.set(id, fullPath)
      }
    }
    shown.push({ policy, text: built.text, refs: built.entryRefs })
    used += textLen + 2
  }
  const prefix = counts(shown.length)
  const rawResult = `${prefix}${shown.map((item) => item.text).join('; ')}`
  if (shown.length === 0 && escapedLength(rawResult) > budget) {
    return { text: clipWholeRefs(rawResult, budget), shown: [], refs: [] }
  }
  const refs = []
  let offset = prefix.length
  for (const item of shown) {
    for (const [id, fullPath, start, end] of item.refs) {
      refs.push([id, fullPath, offset + start, offset + end])
    }
    offset += item.text.length + 2
  }
  return { text: rawResult, shown: shown.map((item) => item.policy), refs }
}

export function explainPolicies(
  policies,
  compact,
  noun,
  budget = SUMMARY_CAUSE_BUDGET,
  longPaths,
  assignedIds
) {
  return planExplanation(policies, compact, noun, budget, longPaths, assignedIds).text
}

function policyLine(policies, incomplete, longPaths, assignedIds) {
  if (policies.length === 0) {
    return ''
  }
  const hasNotStarted = incomplete.some(
    (batch) =>
      batch.ran === false &&
      !batch.unpassable &&
      policies.some((policy) => batchTouchesPolicy(batch, policy))
  )
  const hasUnfinished = incomplete.some(
    (batch) => batch.ran !== false && policies.some((policy) => batchTouchesPolicy(batch, policy))
  )
  const hasUnpassable = incomplete.some(
    (batch) => batch.unpassable && policies.some((policy) => batchTouchesPolicy(batch, policy))
  )
  const problems = [
    hasNotStarted ? 'at least one batch never started' : '',
    hasUnfinished ? 'at least one batch did not finish' : '',
    hasUnpassable ? 'at least one non-UTF-8 path could not be passed to oxlint' : ''
  ].filter(Boolean)
  const lead =
    problems.length > 0
      ? `Lint policy changed; the whole scope it governs was planned to be linted, but ${problems.length === 2 ? problems.join(' and ') : problems.join('; ')}`
      : 'Lint policy changed, so the whole scope it governs is linted'
  const countNote = policies.length > MAX_LISTED ? ` (${listedCount(policies.length)})` : ''
  const items = policies.slice(0, MAX_LISTED).map((policy) => {
    const prefix =
      policy.unreadable?.length > 0 ? `[${policy.unreadable.length} unreadable input(s)] ` : ''
    const { staged, view } = stageIds(assignedIds)
    const built = formatPolicyWhyWithRefs(policy, 60, view)
    const clipped = clipWithRefs(built.text, MAX_CELL_CHARS - prefix.length, built.refs)
    for (const [id, fullPath] of clipped.refs) {
      if (staged.has(id)) {
        assignedIds?.set(id, staged.get(id))
      }
      longPaths.set(id, fullPath)
    }
    return `${prefix ? markdownText(prefix) : ''}${markdownText(clipped.text)}`
  })
  return `${lead}${countNote}: ${items.join('; ')}.`
}

function fullPathOmissionNote(omittedEntries, loggedLongPathIds) {
  if (!loggedLongPathIds) {
    return `${omittedEntries.length} more full path(s) are omitted from this table.`
  }
  const inLog = omittedEntries.filter(([id]) => loggedLongPathIds.has(id))
  const missing = omittedEntries.length - inLog.length
  const truncated = inLog.filter(
    ([, fullPath]) =>
      visibleText(fullPath).replaceAll('##[', '##\\u005b').length > MAX_FULL_PATH_CHARS
  ).length
  const truncNote = truncated > 0 ? ` (${truncated} truncated to ${MAX_FULL_PATH_CHARS} chars)` : ''
  if (missing === 0) {
    return `${omittedEntries.length} more full path(s) are omitted from this table; the step log lists ${truncated > 0 ? `them${truncNote}` : 'every remaining full path'}.`
  }
  if (inLog.length === 0) {
    return `${omittedEntries.length} more full path(s) are omitted from this table; none of them are in the step log due to the full-path log budget.`
  }
  return `${omittedEntries.length} more full path(s) are omitted from this table; the step log lists ${inLog.length} of them${truncNote}, and ${missing} are not in the step log due to the full-path log budget.`
}

export function renderLongPathsSummary(longPaths, { seenLongPaths, loggedLongPathIds } = {}) {
  const unseen = [...(longPaths ?? new Map())].filter(([id]) => !seenLongPaths?.has(id))
  if (unseen.length === 0) {
    return ''
  }
  // Prioritize IDs absent from the step log so the summary fills gaps before repeating logged entries.
  const entries = loggedLongPathIds
    ? [
        ...unseen.filter(([id]) => !loggedLongPathIds.has(id)),
        ...unseen.filter(([id]) => loggedLongPathIds.has(id))
      ]
    : unseen
  const { shown, omitted } = boundedRows(
    entries,
    ([id, fullPath]) => `| ${markdownCode(id)} | ${markdownCode(fullPath, MAX_FULL_PATH_CHARS)} |`,
    LONG_PATHS_TABLE_BYTES
  )
  if (seenLongPaths) {
    for (const [id] of entries.slice(0, shown.length)) {
      seenLongPaths.add(id)
    }
  }
  return [
    '#### Full paths',
    '',
    '| ID | Full path |',
    '| --- | --- |',
    ...shown,
    '',
    ...(omitted > 0
      ? [fullPathOmissionNote(entries.slice(shown.length), loggedLongPathIds), '']
      : [])
  ].join('\n')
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
  loggedLongPathIds,
  seenLongPaths,
  assignedIds,
  onLongPaths,
  overlap = [],
  repeatsUncertain = false
}) {
  const longPaths = new Map()
  const runIds = assignedIds ?? new Map()
  const { summaryLine, dirsLine } = coverageLines(
    { candidates, dirs, linted, incomplete, overlap, repeatsUncertain },
    longPaths,
    runIds
  )
  const header = [
    `Range ${markdownCode(range)}: ${scope}. ${summaryLine}`,
    dirsLine,
    policyLine(policies, incomplete, longPaths, runIds)
  ]
    .filter(Boolean)
    .join('\n\n')
  if (errorCount === 0 && incomplete.length === 0) {
    onLongPaths?.(longPaths)
    const fullPaths = renderLongPathsSummary(longPaths, { seenLongPaths, loggedLongPathIds })
    return `### Main-push lint passed\n\n${header}\n${fullPaths ? `\n${fullPaths}` : ''}`
  }
  const lines = ['### Main-push lint failed', '', header, '']
  if (errorCount > 0) {
    const { shown, omitted } = boundedRows(
      diagnostics,
      (diagnostic, rowPaths) => {
        const location = describeLocation(diagnostic, rowPaths, runIds)
        const id = diagnostic.file ? resolveRowId(diagnostic.file, runIds) : '(no file)'
        return `| ${markdownCode(id)} | ${markdownCode(location)} | ${markdownCode(diagnostic.rule)} | ${markdownText(diagnostic.message)} |`
      },
      FAILURE_TABLE_BYTES,
      longPaths
    )
    lines.push(
      `${errorCount} oxlint error(s). PR checks lint against an older main, so a merge can cross a limit there; fix it on main.`,
      '',
      '| ID | Location | Rule | Message |',
      '| --- | --- | --- | --- |',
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
    const rawBytes = Boolean(batch.unpassable)
    const shownCount = Math.min(batch.files.length, MAX_PATHS_SHOWN)
    const paths = batch.files
      .slice(0, MAX_PATHS_SHOWN)
      .map((file) =>
        markdownCode(
          formatPathRef(file, MAX_INLINE_PATH_CHARS, longPaths, { rawBytes, assignedIds: runIds })
        )
      )
      .join(', ')
    const pathHeading =
      batch.files.length > MAX_PATHS_SHOWN
        ? `Paths (${shownCount} of ${batch.files.length} shown; ${batch.files.length - shownCount} more)`
        : `Paths (${batch.files.length})`
    lines.push(
      `#### ${incompleteHeading(batch)} (${markdownText(batch.reason)})`,
      '',
      `${pathHeading}: ${paths}`,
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
  onLongPaths?.(longPaths)
  const fullPaths = renderLongPathsSummary(longPaths, { seenLongPaths, loggedLongPathIds })
  if (fullPaths) {
    lines.push(fullPaths)
  }
  return lines.join('\n')
}

export function renderAttributionSummary(
  rows,
  {
    noun = 'this push',
    logged = rows.length,
    seenLongPaths,
    loggedLongPathIds,
    assignedIds,
    onLongPaths
  } = {}
) {
  const longPaths = new Map()
  const runIds = assignedIds ?? new Map()
  // Clip notices and descriptions once (using recorded ref spans or pre-clip standalone token spans)
  // so markdownCode/markdownText never cut mid-ID and clipped-off entries never reserve IDs.
  const prepared = rows.map((row) => {
    const noticeSpans = Array.isArray(row.noticeRefs)
      ? row.noticeRefs
      : findStandaloneRefSpans(row.notice, row.longPaths)
    const descSpans = Array.isArray(row.descriptionRefs)
      ? row.descriptionRefs
      : findStandaloneRefSpans(row.description, row.longPaths)
    const noticeClip = row.notice
      ? clipWithRefs(row.notice, MAX_NOTICE_CELL_CHARS, noticeSpans)
      : { text: '', refs: [] }
    const descClip = clipWithRefs(row.description, MAX_CELL_CHARS, descSpans)
    const cited = [
      ...noticeClip.refs.map(([id, fullPath]) => [id, fullPath]),
      ...descClip.refs.map(([id, fullPath]) => [id, fullPath])
    ]
    return { file: row.file, boundedNotice: noticeClip.text, boundedDesc: descClip.text, cited }
  })
  // Validate canonical identities and reserve cited IDs before assigning file IDs, so standalone callers
  // never let an earlier file ID hijack a later row's ref or silently alias two paths under one ID.
  const reserved = new Map(runIds)
  for (const { cited } of prepared) {
    for (const [id, fullPath] of cited) {
      const identity = canonicalPathIdentity(id, fullPath)
      if (reserved.has(id) && reserved.get(id) !== identity) {
        throw new RangeError(
          `Conflicting longPaths ID "${id}" across attribution rows; pass a shared assignedIds map when preparing rows`
        )
      }
      reserved.set(id, identity)
    }
  }
  for (const [id, identity] of reserved) {
    if (!runIds.has(id)) {
      runIds.set(id, identity)
    }
  }
  const { shown, omitted } = boundedRows(
    prepared,
    ({ file, boundedNotice, boundedDesc, cited }, rowPaths) => {
      for (const [id, fullPath] of cited) {
        rowPaths.set(id, fullPath)
      }
      const ref = formatPathRef(file, MAX_INLINE_PATH_CHARS, rowPaths, { assignedIds: runIds })
      const label = boundedNotice ? `${boundedNotice} ${ref}` : ref
      const id = resolveRowId(file, runIds)
      return `| ${markdownCode(id)} | ${markdownCode(label)} | ${markdownText(boundedDesc)} |`
    },
    ATTRIBUTION_TABLE_BYTES,
    longPaths
  )
  onLongPaths?.(longPaths)
  const fullPaths = renderLongPathsSummary(longPaths, { seenLongPaths, loggedLongPathIds })
  return [
    `#### Commits in ${noun} that changed each failing file`,
    '',
    `Newest first. The error may predate them if the file already failed before ${noun}; older revisions are not linted.`,
    '',
    `| ID | File | Changed in ${noun} by |`,
    '| --- | --- | --- |',
    ...shown,
    '',
    ...(omitted > 0
      ? [`${omitted} more file(s) are not shown here; ${logNote(rows.length, logged, 'file')}.`, '']
      : []),
    ...(fullPaths ? [fullPaths] : [])
  ].join('\n')
}
