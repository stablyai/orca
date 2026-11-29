// Lint what a main push changed with the repo's own oxlint configs, then name the commits and merged PRs behind
// each failure. PR checks lint each PR against an older main, so a merge can still push a file over a limit; this
// reports the failure first, then attributes it. The plan comes from the earlier plan step when it ran.
import { appendFileSync, readFileSync } from 'node:fs'
import process from 'node:process'
import { resolveOxlintInvocation } from '../../tool-invocation/oxlint-cli-invocation.mjs'
import { isDirectInvocation } from '../../tool-invocation/script-entry-detection.mjs'
import { governingPolicies } from './main-push-plan.mjs'
import { git } from './main-push-range.mjs'
import {
  chunkFullPathForLog,
  clipWithRefs,
  countCaveat,
  escapeAnnotationData,
  escapeAnnotationProperty,
  escapedLength,
  explainPolicies,
  formatBoundedPathList,
  formatCandidateListWithRefs,
  formatPathRef,
  formatPolicyWhyWithRefs,
  incompleteHeading,
  logLine,
  logText,
  MAX_INLINE_PATH_CHARS,
  MAX_LOG_LINE_CHARS,
  pathNotice,
  pathNoticeWithRefs,
  planExplanation,
  renderAttributionSummary,
  renderLintSummary,
  seedRunIds,
  stageIds,
  truncate,
  unreadableStatus,
  visibleText
} from './main-push-report.mjs'
import { createBatchCollector, runOxlint } from './oxlint-batches.mjs'
import { computePlan, rangeText, reportPlanFailure } from './plan-main-push-lint.mjs'
import {
  attributeFiles,
  compactAttribution,
  createGithubApi,
  describeAttribution,
  MAX_COMPACT_CHARS
} from './push-attribution.mjs'

export { explainPolicies, planExplanation, unreadableStatus }

// GitHub shows at most 10 error annotations per step; the log carries the rest.
const MAX_ANNOTATIONS = 20
// Diagnostic lines have their own count cap; every other log line shares one byte budget.
const MAX_LOG_DIAGNOSTICS = 1_000
const LOG_BUDGET_BYTES = 256 * 1024
// Full-path index lines have their own bounded byte budget so they never starve general/attribution log lines.
const LONG_PATHS_LOG_BYTES = 2 * 1024 * 1024
const MAX_INCOMPLETE_LOGGED = 10
const MAX_LOGGED_PATHS = 50
// Each annotation's text is cut before escaping, so every annotation, and so all of them, have a byte bound.
const MAX_ANNOTATION_CHARS = 2_000
const MAX_ANNOTATION_PATH_CHARS = 500
// A summary cell keeps 500 characters and a log line 1,000; explanations stay under both.
const SUMMARY_CAUSE_BUDGET = 440

export function createReporter(env) {
  let logBytes = 0
  let omittedLines = 0
  let omittedAnnotations = 0
  let annotations = 0
  const write = (line) => process.stdout.write(`${line}\n`)
  return {
    // Escapes and truncates the line; returns whether it fit in the log budget.
    log(text) {
      const line = logText(text, MAX_LOG_LINE_CHARS)
      logBytes += Buffer.byteLength(line) + 1
      if (logBytes > LOG_BUDGET_BYTES) {
        omittedLines += 1
        return false
      }
      write(line)
      return true
    },
    // A line already escaped for the log, outside the shared budget (diagnostics have their own count cap).
    writeEscaped: write,
    error(title, message, location = '') {
      annotations += 1
      if (annotations > MAX_ANNOTATIONS + MAX_INCOMPLETE_LOGGED + 1) {
        omittedAnnotations += 1
        return
      }
      const text = truncate(String(message), MAX_ANNOTATION_CHARS)
      write(
        `::error ${location}title=${escapeAnnotationProperty(truncate(title, 200))}::${escapeAnnotationData(text)}`
      )
    },
    summary(markdown) {
      if (env.GITHUB_STEP_SUMMARY) {
        appendFileSync(env.GITHUB_STEP_SUMMARY, `${markdown}\n`)
      }
    },
    finish() {
      if (omittedLines > 0) {
        write(
          `${omittedLines} more log line(s) were omitted after the ${LOG_BUDGET_BYTES / 1024} KiB log budget.`
        )
      }
      if (omittedAnnotations > 0) {
        write(`${omittedAnnotations} more error annotation(s) were omitted.`)
      }
    }
  }
}

function mergePaths(target, staged) {
  if (!target || !staged) {
    return
  }
  for (const [id, fullPath] of staged) {
    target.set(id, fullPath)
  }
}

export function reportDiagnostics(diagnostics, errorCount, reporter, longPaths, assignedIds) {
  const runIds = seedRunIds(assignedIds, longPaths)
  for (const diagnostic of diagnostics.slice(0, MAX_LOG_DIAGNOSTICS)) {
    reporter.writeEscaped(logLine(diagnostic, MAX_LOG_LINE_CHARS, longPaths, runIds))
  }
  if (errorCount > MAX_LOG_DIAGNOSTICS) {
    reporter.writeEscaped(
      `${errorCount - MAX_LOG_DIAGNOSTICS} more oxlint error(s) are not listed.`
    )
  }
  for (const diagnostic of diagnostics.slice(0, MAX_ANNOTATIONS)) {
    // A path too long to bound is left out of the location property; the message carries its short id and line:col.
    const location =
      diagnostic.file &&
      !diagnostic.ambiguous &&
      !diagnostic.unverified &&
      diagnostic.file.length <= MAX_ANNOTATION_PATH_CHARS
        ? `file=${escapeAnnotationProperty(diagnostic.file)},line=${diagnostic.line},col=${diagnostic.col},`
        : ''
    // An annotation without a location property leads with display-escaped notice and bounded path ref,
    // so control characters in path text cannot decode back into line breaks inside the annotation UI.
    const notice = pathNotice(diagnostic, longPaths, runIds)
    const ref =
      diagnostic.file && !location
        ? `${formatPathRef(diagnostic.file, MAX_INLINE_PATH_CHARS, longPaths, { assignedIds: runIds })}:${diagnostic.line}:${diagnostic.col}`
        : ''
    const printed =
      notice && ref
        ? `${visibleText(notice)} oxlint reported ${visibleText(ref)}: `
        : ref
          ? `${visibleText(ref)}: `
          : notice
            ? `${visibleText(notice)}: `
            : ''
    reporter.error(diagnostic.rule, `${printed}${diagnostic.message}`, location)
  }
  return Math.min(diagnostics.length, MAX_LOG_DIAGNOSTICS)
}

// Returns how many groups of unlinted paths are in the log, which the summary then cites.
export function reportIncomplete(incomplete, reporter, longPaths, assignedIds) {
  let logged = 0
  const runIds = seedRunIds(assignedIds, longPaths)
  for (const batch of incomplete.slice(0, MAX_INCOMPLETE_LOGGED)) {
    const output = batch.output.trim().slice(0, 4_000)
    reporter.error(
      'Main-push lint',
      `${incompleteHeading(batch)} (${batch.reason})${output ? `:\n${output}` : '.'}`
    )
    // A run that started may have linted some of its paths before it stopped, whatever it printed.
    const label = batch.ran !== false ? 'Not fully linted' : 'Not linted'
    const batchPaths = longPaths ? new Map() : undefined
    const list = formatBoundedPathList(batch.files, {
      maxChars: MAX_LOG_LINE_CHARS - 80,
      maxCount: MAX_LOGGED_PATHS,
      registry: batchPaths,
      existing: longPaths,
      assignedIds: runIds,
      rawBytes: Boolean(batch.unpassable)
    })
    const countPrefix =
      list.omitted > 0
        ? ` (${list.shown} of ${batch.files.length} shown; ${list.omitted} more)`
        : ''
    if (reporter.log(`${label}${countPrefix}: ${list.text}`)) {
      logged += 1
      mergePaths(longPaths, batchPaths)
    }
  }
  if (incomplete.length > MAX_INCOMPLETE_LOGGED) {
    reporter.log(
      `${incomplete.length - MAX_INCOMPLETE_LOGGED} more group(s) of unlinted paths are not listed.`
    )
  }
  return logged
}

// Emit bounded full paths for every shortened path id in the log; never shares a line with qualifiers,
// and accounts for all chunks of an entry atomically against its dedicated byte budget.
export function reportLongPaths(
  longPaths,
  reported,
  reporter,
  loggedIds = new Set(),
  budget = { used: 0, limit: LONG_PATHS_LOG_BYTES, omitted: 0 }
) {
  for (const [id, fullPath] of longPaths) {
    if (reported.has(id)) {
      continue
    }
    reported.add(id)
    const parts = chunkFullPathForLog(fullPath)
    const lines =
      parts.length <= 1
        ? [`Full path ${id} (${fullPath.length} chars): ${parts[0]}`]
        : parts.map(
            (part, index) =>
              `Full path ${id} (${index + 1}/${parts.length}, ${fullPath.length} chars): ${part}`
          )
    const entryBytes = lines.reduce((total, line) => total + Buffer.byteLength(line) + 1, 0)
    if (budget.used + entryBytes > budget.limit) {
      budget.omitted += 1
      continue
    }
    budget.used += entryBytes
    for (const line of lines) {
      reporter.writeEscaped(line)
    }
    loggedIds.add(id)
  }
}

// oxlint 1.94 prints a literal backslash in a reported path as a slash. For each printed name that a tracked
// file with a backslash can produce, every tracked file it may stand for (the slash form first, if tracked).
export async function backslashIndex(root) {
  const tracked = (await git(['ls-files', '-z'], root)).split('\0').filter(Boolean)
  const byPrinted = new Map()
  for (const file of tracked.filter((name) => name.includes('\\'))) {
    const printed = file.replaceAll('\\', '/')
    byPrinted.set(printed, [...(byPrinted.get(printed) ?? []), file])
  }
  if (byPrinted.size > 0) {
    const trackedSet = new Set(tracked)
    for (const [printed, files] of byPrinted) {
      if (trackedSet.has(printed)) {
        files.unshift(printed)
      }
    }
  }
  return byPrinted
}

// Map each printed name back to the one tracked file it stands for; when it could be several, keep it, mark it
// ambiguous, and leave the location and attribution out.
export function resolveReportedPaths(diagnostics, index) {
  for (const diagnostic of diagnostics) {
    const candidates = index.get(diagnostic.file)
    if (candidates?.length === 1) {
      diagnostic.file = candidates[0]
    } else if (candidates) {
      diagnostic.ambiguous = candidates
    }
  }
}

async function reportAttribution({
  diagnostics,
  plan,
  env,
  reporter,
  api,
  logLongPaths,
  reportedLogPaths,
  loggedLongPathIds,
  longPathLogBudget,
  seenLongPaths,
  assignedIds
}) {
  const failing = [
    ...new Set(
      diagnostics
        .filter((diagnostic) => !diagnostic.ambiguous && !diagnostic.unverified)
        .map((diagnostic) => diagnostic.file)
        .filter(Boolean)
    )
  ]
  const ambiguous = new Map(
    diagnostics
      .filter((diagnostic) => diagnostic.ambiguous)
      .map((diagnostic) => [diagnostic.file, diagnostic.ambiguous])
  )
  // Without the tracked-path index, a printed path may not be the tracked file: no lookup is made for it.
  const unverified = [
    ...new Set(
      diagnostics.filter((diagnostic) => diagnostic.unverified).map((diagnostic) => diagnostic.file)
    )
  ]
  if (failing.length === 0 && ambiguous.size === 0 && unverified.length === 0) {
    return
  }
  const ref = env.GITHUB_REF_NAME || 'main'
  const noun = plan.event === 'push' ? 'this push' : 'the linted range'
  const touched = new Set(plan.touched)
  const policiesFor = new Map(
    failing
      .filter((file) => !touched.has(file))
      .map((file) => [file, governingPolicies(file, plan.policies)])
  )
  const prefix = (file) =>
    `${formatPathRef(file, MAX_INLINE_PATH_CHARS, undefined, { existing: assignedIds })}: not changed in ${noun}; linted because `
  const logBudget = (file) => MAX_LOG_LINE_CHARS - escapedLength(prefix(file))
  // Only inputs the report can show are looked up: each explanation is planned first with the longest compact
  // attribution, so the real one shows at least those changes, and only their first inputs.
  const longest = () => 'x'.repeat(MAX_COMPACT_CHARS)
  const displayable = [...policiesFor].flatMap(([file, policies]) =>
    planExplanation(policies, longest, noun, logBudget(file))
      .shown.map((policy) => policy.paths[0])
      .filter(Boolean)
  )
  const lookups = [...new Set([...failing.filter((file) => touched.has(file)), ...displayable])]
  const attributions = env.GITHUB_REPOSITORY
    ? await attributeFiles(lookups, {
        base: plan.base,
        head: plan.head,
        repo: env.GITHUB_REPOSITORY,
        ref,
        api: api ?? createGithubApi(env)
      })
    : new Map()
  const describe = (file) => describeAttribution(attributions.get(file), ref)
  const compact = (file) => compactAttribution(attributions.get(file))
  // The summary cell and the log line each get an explanation sized for them, with exact ref spans.
  const shiftRefs = (refs, offset) => refs.map(([id, p, s, e]) => [id, p, offset + s, offset + e])
  const becauseOf = (file, budget, registry) => {
    const lead = `not changed in ${noun}; linted because `
    const explained = planExplanation(
      policiesFor.get(file),
      compact,
      noun,
      budget,
      registry,
      assignedIds
    )
    return { text: `${lead}${explained.text}`, refs: shiftRefs(explained.refs, lead.length) }
  }
  const rows = [
    ...failing.map((file) => {
      if (touched.has(file)) {
        return { file, description: describe(file), logDescription: describe(file) }
      }
      const rowLogPaths = new Map()
      const summaryCause = becauseOf(file, SUMMARY_CAUSE_BUDGET)
      const logCause = becauseOf(file, logBudget(file), rowLogPaths)
      return {
        file,
        description: summaryCause.text,
        descriptionRefs: summaryCause.refs,
        logDescription: logCause.text,
        logPaths: rowLogPaths
      }
    }),
    ...[...ambiguous].map(([file, candidates]) => {
      const rowLogPaths = new Map()
      const noticeBuilt = pathNoticeWithRefs({ ambiguous: candidates }, assignedIds)
      const descLead = 'not attributed: oxlint reported a path matching '
      const descBuilt = formatCandidateListWithRefs(candidates, assignedIds)
      return {
        file,
        notice: noticeBuilt.text,
        noticeRefs: noticeBuilt.refs,
        logNotice: pathNotice({ ambiguous: candidates }, rowLogPaths, assignedIds),
        description: `${descLead}${descBuilt.text}`,
        descriptionRefs: shiftRefs(descBuilt.refs, descLead.length),
        logDescription: `not attributed: oxlint reported a path matching ${candidates.length} tracked file(s)`,
        logPaths: rowLogPaths,
        unclear: true
      }
    }),
    ...unverified.map((file) => ({
      file,
      notice: pathNotice({ unverified: true }),
      logNotice: pathNotice({ unverified: true }),
      description:
        'not attributed: tracked files could not be read, so this printed path is unverified',
      logDescription:
        'not attributed: tracked files could not be read, so this printed path is unverified',
      unclear: true
    }))
  ]
  let logged = 0
  for (const { file, logDescription, unclear, logNotice, logPaths: rowLogPaths } of rows) {
    // A path notice leads; every row uses a bounded path ref with its short id, so qualifiers stay intact.
    const linePaths = new Map(rowLogPaths ?? [])
    const name = `${logNotice ? `${logNotice} ` : ''}${formatPathRef(file, MAX_INLINE_PATH_CHARS, linePaths, { assignedIds })}`
    const line =
      touched.has(file) && !unclear
        ? `${name}: changed in ${noun} by ${logDescription}`
        : `${name}: ${logDescription}`
    if (reporter.log(line)) {
      logged += 1
      mergePaths(logLongPaths, linePaths)
    }
  }
  const flushLongPaths = (paths) =>
    reportLongPaths(paths, reportedLogPaths, reporter, loggedLongPathIds, longPathLogBudget)
  flushLongPaths(logLongPaths)
  reporter.summary(
    renderAttributionSummary(rows, {
      noun,
      logged,
      seenLongPaths,
      loggedLongPathIds,
      assignedIds,
      onLongPaths: flushLongPaths
    })
  )
}

function readPlan(env, root) {
  if (env.MAIN_PUSH_LINT_PLAN) {
    return JSON.parse(readFileSync(env.MAIN_PUSH_LINT_PLAN, 'utf8'))
  }
  return computePlan({ env, root })
}

export async function main({
  env = process.env,
  root = process.cwd(),
  invocationRoot = root,
  api
} = {}) {
  const reporter = createReporter(env)
  let plan
  try {
    plan = await readPlan(env, root)
  } catch (error) {
    reportPlanFailure(env, error)
    return 1
  }
  const range = rangeText(plan)
  const targets = [...plan.dirs, ...plan.files]
  const assignedIds = new Map()
  const logLongPaths = new Map()
  const reportedLogPaths = new Set()
  const loggedLongPathIds = new Set()
  const longPathLogBudget = { used: 0, limit: LONG_PATHS_LOG_BYTES, omitted: 0 }
  const seenLongPaths = new Set()
  // Every rendered line puts its fixed facts and qualifiers before any bounded path ref, so cutting never drops them.
  const walkedPaths = new Map()
  const walkedList =
    plan.dirs.length > 0
      ? formatBoundedPathList(plan.dirs, {
          maxChars: MAX_LOG_LINE_CHARS - 260,
          maxCount: 10,
          separator: ', ',
          registry: walkedPaths,
          assignedIds
        })
      : null
  const walked = walkedList
    ? `; walking ${plan.dirs.length} director(ies)${walkedList.omitted > 0 ? ` (${walkedList.shown} shown; ${walkedList.omitted} more)` : ''}: ${walkedList.text}`
    : ''
  if (
    reporter.log(
      `Linting ${range} (${plan.scope}): ${plan.touched.length} changed candidate file(s), ${plan.files.length} named explicitly${walked}.`
    )
  ) {
    mergePaths(logLongPaths, walkedPaths)
  }
  for (const policy of plan.policies) {
    const policyPaths = new Map()
    const { staged: headIds, view: headView } = stageIds(assignedIds)
    const head = `Lint policy changed${unreadableStatus(policy)}: linting everything under ${formatPathRef(policy.dir, MAX_INLINE_PATH_CHARS, policyPaths, { assignedIds: headView })}, because `
    const { staged: whyIds, view: whyView } = stageIds(headView)
    const builtWhy = formatPolicyWhyWithRefs(policy, 60, whyView)
    const clippedWhy = clipWithRefs(
      builtWhy.text,
      MAX_LOG_LINE_CHARS - escapedLength(head),
      builtWhy.refs
    )
    if (reporter.log(`${head}${clippedWhy.text}`)) {
      for (const [id, key] of headIds) {
        assignedIds.set(id, key)
      }
      mergePaths(logLongPaths, policyPaths)
      for (const [id, fullPath] of clippedWhy.refs) {
        if (whyIds.has(id)) {
          assignedIds.set(id, whyIds.get(id))
        }
        logLongPaths.set(id, fullPath)
      }
    }
  }
  // The tracked-path index is best effort; without it no repeat is dropped, and the count says so.
  let index = new Map()
  let indexError = null
  try {
    index = await backslashIndex(root)
  } catch (error) {
    indexError = error
  }
  const collector = createBatchCollector(
    {},
    {
      overlap: plan.overlap ?? [],
      uncertain: new Set(
        [...index].filter(([, files]) => files.length > 1).map(([printed]) => printed)
      ),
      uncertainAll: Boolean(indexError)
    }
  )
  let results = collector.result()
  if (targets.length > 0) {
    try {
      const invocation = resolveOxlintInvocation(invocationRoot)
      // Each child's output is digested as it ends, so earlier results survive a later stall.
      await runOxlint(targets, { cwd: root, invocation, onResult: collector.add })
      results = collector.result()
    } catch (error) {
      results = collector.result()
      results.incomplete.push({
        files: targets,
        ran: false,
        reason: 'could not run oxlint',
        output: `${error.message}\n`
      })
    }
  }
  if (plan.unrepresentable.length > 0) {
    results.incomplete.push({
      files: plan.unrepresentable,
      ran: false,
      unpassable: true,
      reason: 'the path is not valid UTF-8, so it cannot be passed to oxlint exactly',
      output: ''
    })
  }
  const { diagnostics, errorCount, incomplete, linted } = results
  // Mapping printed paths back to tracked files is best effort; a failure must not cost the verdict.
  if (indexError) {
    for (const diagnostic of diagnostics) {
      diagnostic.unverified = Boolean(diagnostic.file)
    }
    reporter.log(
      `Could not map reported paths to tracked files, so paths are shown as oxlint printed them: ${truncate(String(indexError.message), 300)}`
    )
  } else {
    resolveReportedPaths(diagnostics, index)
  }
  const flushLongPaths = (paths) =>
    reportLongPaths(paths, reportedLogPaths, reporter, loggedLongPathIds, longPathLogBudget)
  // The verdict, locations and summary are published before any optional PR lookup.
  const loggedDiagnostics = reportDiagnostics(
    diagnostics,
    errorCount,
    reporter,
    logLongPaths,
    assignedIds
  )
  const loggedIncomplete = reportIncomplete(incomplete, reporter, logLongPaths, assignedIds)
  flushLongPaths(logLongPaths)
  reporter.summary(
    renderLintSummary({
      range,
      scope: plan.scope,
      candidates: plan.touched.length,
      dirs: plan.dirs,
      policies: plan.policies,
      linted,
      diagnostics,
      errorCount,
      incomplete,
      loggedDiagnostics,
      loggedIncomplete,
      loggedLongPathIds,
      seenLongPaths,
      assignedIds,
      onLongPaths: flushLongPaths,
      overlap: plan.overlap ?? [],
      repeatsUncertain: results.repeatsUncertain
    })
  )
  reporter.log(
    `oxlint reported linting ${linted} file(s); ${plan.touched.length} changed candidate file(s)${countCaveat({ overlap: plan.overlap ?? [], repeatsUncertain: results.repeatsUncertain })}.`
  )
  await reportAttribution({
    diagnostics,
    plan,
    env,
    reporter,
    api,
    logLongPaths,
    reportedLogPaths,
    loggedLongPathIds,
    longPathLogBudget,
    seenLongPaths,
    assignedIds
  })
  if (longPathLogBudget.omitted > 0) {
    reporter.writeEscaped(
      `${longPathLogBudget.omitted} more full path(s) were omitted after the ${longPathLogBudget.limit / 1024} KiB full-path log budget.`
    )
  }
  reporter.finish()
  return errorCount > 0 || incomplete.length > 0 ? 1 : 0
}

if (isDirectInvocation(import.meta.url, process.argv[1])) {
  process.exitCode = await main()
}
