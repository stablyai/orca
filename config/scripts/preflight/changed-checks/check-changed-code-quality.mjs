import { spawnSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import process from 'node:process'
import { pathToFileURL } from 'node:url'
import {
  createFileCache,
  readCachedBuffer,
  readCachedLines
} from './changed-code-quality-scan-files.mjs'
import {
  isVendoredSource,
  VENDORED_SOURCE_PREFIXES
} from '../../static-analysis/repository-layout/vendored-source.mjs'
import {
  AST_GREP_SCAN_PATHS,
  scanAddedLineRules
} from '../../static-analysis/structural-scan/ast-grep-scan.mjs'
import {
  isRegularFile,
  listChangedFiles,
  readChangedSources,
  resolveComparisonBase,
  runGit
} from '../../git/pr-diff-base/changed-sources.mjs'
import { dropReverts } from '../../git/pr-diff-base/revert-history.mjs'
import { resolveOxlintInvocation } from '../../tool-invocation/oxlint-cli-invocation.mjs'
import { threadArguments } from '../../tool-invocation/few-files-threads.mjs'
import { typeAwareScanGroups } from '../../static-analysis/type-aware-lint/narrow-type-aware-projects.mjs'
import { createExistingTypeAssertionMatcher } from '../../static-analysis/type-assertion-budget/existing-type-assertions.mjs'
import { scanClassChainGrowth } from './class-chain-growth.mjs'
import { isCodeQualityInput, LINTABLE, MODEL_LIST } from './code-quality-inputs.mjs'
import { ADDED_LINES_ONLY, EMPTY_BLOCK_CODE, OXLINT_SCANS } from './changed-code-quality-scans.mjs'
import { scanFunctionGrowth } from './function-growth.mjs'
import { ENFORCED_FROM, isGrowthEnforced } from './growth-rule-scope.mjs'
import { isMovedEmptyBlock, normalizeSourceLine } from './moved-source-lines.mjs'
import { scanUpwardImportGrowth } from './upward-import-growth.mjs'
import {
  JS_PLUGIN_DISABLE_PATTERN,
  SECONDARY_SCAN_DISABLE_PATTERN
} from './secondary-scan-directive-pattern.mjs'

// Windows caps a command line near 32K characters.
const MAX_PATH_ARGUMENT_CHARS = 24_000
// oxlint-disable-next-line no-control-regex -- matches the names Git writes in quotes
const QUOTED_PATH_PATTERN = /[\u0000-\u001f\u007f"\\]/
const ROOT_CODE_QUALITY_IGNORED_PREFIXES = ['cloud/', ...VENDORED_SOURCE_PREFIXES]
const CASTING_RULE = 'typescript/consistent-type-assertions'
const CASTING_DISABLE_PATTERN =
  /\/[/*]\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?\s[^\n]*typescript\/consistent-type-assertions/
// Interpolated so this line is not itself a casting directive the gate would scan.
const CASTING_SUPPRESSION_FORM = `// oxlint-disable-next-line ${CASTING_RULE} -- SAFETY: <why this cast is sound>`
const CASTING_HINT = `Use a type annotation, \`satisfies\`, or a type guard instead (\`as const\` is allowed). If a cast is unavoidable, put \`${CASTING_SUPPRESSION_FORM}\` on the line above it.`
const SIDE_EFFECT_IMPORTS_CONFIG = 'config/oxlint-side-effect-imports.json'
const DIAGNOSTIC_HINTS = {
  [EMPTY_BLOCK_CODE]: '(say in a short comment inside the block why it is empty).',
  'typescript(consistent-type-assertions)': CASTING_HINT,
  'import(no-unassigned-import)': `or deleted, because this line uses nothing from it. If loading it does something, add it to "allow" in ${SIDE_EFFECT_IMPORTS_CONFIG} instead.`
}
const REACT_DOCTOR_DISABLE_PATTERN =
  /^\s*\/[/*]\s*(?:oxlint|eslint)-disable(?:-next-line|-line)?\s+react-doctor\/[\w-]+(?:\s*,\s*react-doctor\/[\w-]+)*\s*(?:--(?:(?!\*\/).)*)?(?:\*\/)?\s*$/
const EXPLICIT_DISABLE_RULE_PATTERN = /(?:-disable(?:-next-line|-line)?\s+|^)[\w-]+(?:\/[\w-]+)?/

const SUPPRESSED_REACT_DOCTOR_DIAGNOSTICS = new Map([
  [
    'react-doctor(no-adjust-state-on-prop-change)',
    new Set([
      'src/renderer/src/components/task-page/github/issue-creation/use-task-page-github-issue-draft.ts',
      'src/renderer/src/components/task-page/jira/creation/use-task-page-jira-creation-state.ts'
    ])
  ],
  [
    'react-doctor(no-derived-state-effect)',
    new Set([
      // The open-cycle reset effect predates this entry; it surfaced when its body changed.
      'src/renderer/src/components/right-sidebar/source-control/ai/useSourceControlAgentActionDialog.ts'
    ])
  ],
  [
    // Existing timer effects clean variable handle sets through addTimer; rule expects one named handle and falsely reports both.
    // Exemption is per-file, covering those two effects; this file has no other timer effects.
    'react-doctor(effect-needs-cleanup)',
    new Set(['mobile/src/session/use-mobile-session-startup.ts'])
  ]
])

/** Added line ranges by file, from a `--unified=0` diff with `b/` prefixes. */
export function parseAddedLineRanges(diff) {
  const rangesByFile = new Map()
  const hunkPattern = /^@@ -\d+(?:,(\d+))? \+(\d+)(?:,(\d+))? @@/
  let file
  // Hunk text can itself look like a header, so step over exactly the lines each hunk declares.
  let hunkLines = 0
  for (const line of diff.split('\n')) {
    if (hunkLines > 0) {
      hunkLines -= line.startsWith('\\') ? 0 : 1
      continue
    }
    if (line.startsWith('+++ ')) {
      // Git ends a path that contains spaces with a tab.
      file = line.replace(/\t$/, '').slice('+++ b/'.length)
      continue
    }
    const match = hunkPattern.exec(line)
    if (!match) {
      continue
    }
    const start = Number.parseInt(match[2], 10)
    const [removed, added] = [match[1], match[3]].map((count) => Number.parseInt(count ?? '1', 10))
    hunkLines = removed + added
    if (added > 0) {
      const ranges = rangesByFile.get(file) ?? []
      ranges.push({ start, end: start + added - 1 })
      rangesByFile.set(file, ranges)
    }
  }
  return rangesByFile
}

/** Splits `changes` so each group's paths fit one command line. */
function groupByPathLength(changes) {
  const groups = []
  let length = Infinity
  for (const change of changes) {
    const added = change.paths.reduce((total, file) => total + file.length + 3, 0)
    if (length + added > MAX_PATH_ARGUMENT_CHARS) {
      groups.push([])
      length = 0
    }
    groups.at(-1).push(change)
    length += added
  }
  return groups
}

export function overlapsAddedLines(startLine, endLine, ranges) {
  return ranges.some((range) => startLine <= range.end && endLine >= range.start)
}

export function isRootCodeQualityPath(file) {
  return !ROOT_CODE_QUALITY_IGNORED_PREFIXES.some((prefix) => file.startsWith(prefix))
}

export function collectAddedLineRanges(
  root,
  requestedBase,
  { includePath = (file) => isRootCodeQualityPath(file) && LINTABLE.test(file) } = {}
) {
  const comparisonBase = resolveComparisonBase(root, requestedBase)
  const changedFiles = listChangedFiles(root, comparisonBase)
  const changes = changedFiles
    .filter(({ file }) => file && includePath(file) && isRegularFile(path.join(root, file)))
    .map(({ file, basePath, untracked }) => {
      const baseIncluded = Boolean(basePath && includePath(basePath))
      return {
        file,
        untracked,
        paths: baseIncluded && basePath !== file ? [basePath, file] : [file],
        // Git quotes these names, and an excluded rename source must not pair with another file.
        separate: QUOTED_PATH_PATTERN.test(file) || Boolean(basePath && !baseIncluded)
      }
    })
  const tracked = changes.filter(({ untracked }) => !untracked)
  const rangesByChangedFile = new Map()
  for (const group of [
    ...groupByPathLength(tracked.filter(({ separate }) => !separate)),
    ...tracked.filter(({ separate }) => separate).map((change) => [change])
  ]) {
    const diff = runGit(root, [
      '--literal-pathspecs',
      '-c',
      'core.quotePath=false',
      'diff',
      '--find-renames',
      '--unified=0',
      '--inter-hunk-context=0',
      '--no-color',
      '--no-ext-diff',
      '--src-prefix=a/',
      '--dst-prefix=b/',
      comparisonBase,
      '--',
      ...group.flatMap(({ paths }) => paths)
    ])
    const ranges = parseAddedLineRanges(diff)
    for (const { file, separate } of group) {
      rangesByChangedFile.set(file, separate ? [...ranges.values()].flat() : ranges.get(file))
    }
  }

  const rangesByFile = new Map()
  for (const { file, untracked } of changes) {
    const ranges = untracked
      ? [{ start: 1, end: readFileSync(path.join(root, file), 'utf8').split(/\r?\n/).length }]
      : rangesByChangedFile.get(file)
    if (ranges?.length > 0) {
      rangesByFile.set(file, ranges)
    }
  }
  return { comparisonBase, rangesByFile, changedFiles }
}

function parseOxlintOutput(stdout, label) {
  const start = stdout.indexOf('{')
  const end = stdout.lastIndexOf('}')
  if (start === -1 || end === -1) {
    throw new Error(`${label} did not return Oxlint JSON output.`)
  }
  return JSON.parse(stdout.slice(start, end + 1))
}

function normalizedDiagnosticPath(root, filename) {
  const absolutePath = path.isAbsolute(filename) ? filename : path.join(root, filename)
  return path.relative(root, absolutePath).split(path.sep).join('/')
}

function diagnosticLineRange(root, filename, span, fileCache) {
  const startLine = span.line
  if (!Number.isInteger(startLine)) {
    return null
  }
  if (!Number.isInteger(span.offset) || !Number.isInteger(span.length) || span.length === 0) {
    return { start: startLine, end: startLine }
  }
  const absolutePath = path.isAbsolute(filename) ? filename : path.join(root, filename)
  const source = readCachedBuffer(absolutePath, fileCache)
  const highlighted = source.subarray(span.offset, span.offset + span.length).toString('utf8')
  return { start: startLine, end: startLine + (highlighted.match(/\n/g)?.length ?? 0) }
}

// Split files mark moved code added; exempt diagnostic blocks already verbatim/contiguous in touched base files to avoid demanding unrelated edits.
export function isMovedCode(highlightedLines, baseBlocks) {
  return createMovedCodeMatcher(baseBlocks)(highlightedLines)
}

export function createMovedCodeMatcher(baseBlocks) {
  // Base-revision blocks stay fixed for the gate run; normalize each visited block once.
  const normalizedBlocks = new Map()
  return (highlightedLines) => matchMovedCode(highlightedLines, baseBlocks, normalizedBlocks)
}

function matchMovedCode(highlightedLines, baseBlocks, normalizedBlocks) {
  const needle = highlightedLines.map(normalizeSourceLine).filter((line) => line !== '')
  if (needle.length === 0) {
    return false
  }
  // Moved diagnostics can extend into changed dependency arrays; require same base anchor, preserved order and near-complete span rather than exact whole-block equality.
  const MIN_COVERAGE = 0.9
  return baseBlocks.some((block) => {
    let haystack = normalizedBlocks.get(block)
    if (!haystack) {
      haystack = block.map(normalizeSourceLine).filter((line) => line !== '')
      normalizedBlocks.set(block, haystack)
    }
    for (let start = 0; start < haystack.length; start += 1) {
      if (haystack[start] !== needle[0]) {
        continue
      }
      let matched = 1
      let cursor = start + 1
      for (let index = 1; index < needle.length && cursor < haystack.length; index += 1) {
        while (cursor < haystack.length && haystack[cursor] !== needle[index]) {
          cursor += 1
        }
        if (cursor < haystack.length) {
          matched += 1
          cursor += 1
        }
      }
      if (matched / needle.length >= MIN_COVERAGE) {
        return true
      }
    }
    return false
  })
}

function diagnosticHighlightedLines(root, filename, span, fileCache, linesAbove = 0) {
  const absolutePath = path.isAbsolute(filename) ? filename : path.join(root, filename)
  const source = readCachedLines(absolutePath, fileCache)
  const range = diagnosticLineRange(root, filename, span, fileCache)
  if (range === null) {
    return []
  }
  return source.slice(Math.max(0, range.start - 1 - linesAbove), range.end)
}

export function diagnosticTouchesAddedLines(
  diagnostic,
  rangesByFile,
  root = process.cwd(),
  baseBlocks = [],
  movedCodeMatcher = isMovedCode,
  existingAssertionMatcher = () => false,
  fileCache = undefined
) {
  const file = normalizedDiagnosticPath(root, diagnostic.filename)
  const ranges = rangesByFile.get(file)
  if (!ranges) {
    return false
  }
  return (diagnostic.labels ?? []).some((label) => {
    const lineRange = diagnosticLineRange(root, diagnostic.filename, label.span, fileCache)
    if (lineRange === null || !overlapsAddedLines(lineRange.start, lineRange.end, ranges)) {
      return false
    }
    if (diagnostic.code === 'typescript(consistent-type-assertions)') {
      const { offset, length } = label.span
      if (Number.isInteger(offset) && offset >= 0 && Number.isInteger(length) && length > 0) {
        const absolute = path.isAbsolute(diagnostic.filename)
          ? diagnostic.filename
          : path.join(root, diagnostic.filename)
        const source = readCachedBuffer(absolute, fileCache)
        if (offset + length <= source.length) {
          const fragment = source.subarray(offset, offset + length).toString('utf8')
          if (existingAssertionMatcher(fragment)) {
            return false
          }
        }
      }
    }
    const isEmptyBlock = diagnostic.code === EMPTY_BLOCK_CODE
    const linesAbove = isEmptyBlock ? 1 : 0
    return !(isEmptyBlock ? isMovedEmptyBlock : movedCodeMatcher)(
      diagnosticHighlightedLines(root, diagnostic.filename, label.span, fileCache, linesAbove),
      baseBlocks
    )
  })
}

function annotationValue(value) {
  return String(value).replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
}

function printDiagnostic(diagnostic, root, level = 'error') {
  const file = normalizedDiagnosticPath(root, diagnostic.filename)
  const line = diagnostic.labels?.[0]?.span?.line ?? 1
  const code = diagnostic.code ?? 'oxlint'
  const hint = DIAGNOSTIC_HINTS[code]
  const message = hint ? `${diagnostic.message} ${hint}` : diagnostic.message
  console.error(
    `::${level} file=${annotationValue(file)},line=${line},title=${annotationValue(code)}::${annotationValue(message)}`
  )
  console.error(`${level === 'error' ? '' : `${level}: `}${file}:${line} ${code}: ${message}`)
}

// Why: only the focused scan enforces `assertionStyle: never`, so under the root config an
// `as` cast is legal and the required SAFETY: directive reads as unused. The untyped
// scan reports that as a warning, which the gate counts, so exempt exactly those directives.
export function isCastingDirectiveUnusedWarning(diagnostic, root, fileCache = undefined) {
  if (!/^Unused (?:oxlint|eslint)-disable/.test(diagnostic.message ?? '')) {
    return false
  }
  return (diagnostic.labels ?? []).some((label) =>
    diagnosticHighlightedLines(root, diagnostic.filename, label.span, fileCache).some((line) =>
      CASTING_DISABLE_PATTERN.test(line)
    )
  )
}

// Unloaded plugin directives are checked by their owning scan.
export function isUnloadedPluginDirectiveUnusedWarning(
  diagnostic,
  root,
  scanLabel,
  fileCache = undefined
) {
  if (!/^Unused (?:oxlint|eslint)-disable/.test(diagnostic.message ?? '')) {
    return false
  }
  if (scanLabel === 'React Doctor') {
    const labels = diagnostic.labels ?? []
    return (
      labels.length > 0 &&
      labels.every(({ span }) => {
        if (span.offset === undefined || span.length === undefined) {
          return false
        }
        const file = path.isAbsolute(diagnostic.filename)
          ? diagnostic.filename
          : path.join(root, diagnostic.filename)
        // Oxlint spans use UTF-8 byte offsets, including before non-ASCII comments.
        const directive = readCachedBuffer(file, fileCache)
          .subarray(span.offset, span.offset + span.length)
          .toString('utf8')
        const rules = directive.split('--')[0]
        return EXPLICIT_DISABLE_RULE_PATTERN.test(rules) && !/\breact-doctor\//.test(rules)
      })
    )
  }
  return (diagnostic.labels ?? []).some((label) =>
    diagnosticHighlightedLines(root, diagnostic.filename, label.span, fileCache).some(
      (line) =>
        REACT_DOCTOR_DISABLE_PATTERN.test(line) ||
        JS_PLUGIN_DISABLE_PATTERN.test(line) ||
        (scanLabel === 'code quality' && SECONDARY_SCAN_DISABLE_PATTERN.test(line))
    )
  )
}

// Why: oxlint cannot require that every casting suppression carry a
// line-specific SAFETY: rationale, so the directive text itself is checked over added lines.
export function findCastingDirectivesMissingSafety(root, rangesByFile, fileCache = undefined) {
  const findings = []
  for (const [file, ranges] of rangesByFile) {
    const absolutePath = path.join(root, file)
    if (!existsSync(absolutePath)) {
      continue
    }
    readCachedLines(absolutePath, fileCache).forEach((text, index) => {
      const line = index + 1
      if (
        CASTING_DISABLE_PATTERN.test(text) &&
        !text.includes('SAFETY:') &&
        overlapsAddedLines(line, line, ranges)
      ) {
        findings.push({
          filename: file,
          code: `${CASTING_RULE} (missing SAFETY:)`,
          message: `Suppressing ${CASTING_RULE} requires a line-specific "SAFETY:" explanation, e.g. \`${CASTING_SUPPRESSION_FORM}\`.`,
          labels: [{ span: { line } }]
        })
      }
    })
  }
  return findings
}

function isSuppressedDiagnostic(diagnostic, root) {
  const files = SUPPRESSED_REACT_DOCTOR_DIAGNOSTICS.get(diagnostic.code)
  return files?.has(normalizedDiagnosticPath(root, diagnostic.filename)) ?? false
}

function runOxlintScan(root, scan, files, cwd = root, env = process.env) {
  const batches = groupByPathLength(files.map((file) => ({ paths: [file] })))
  // Only where the command line needs it: every run loads the type-aware program again.
  if (process.platform === 'win32' && batches.length > 1) {
    return batches.flatMap((batch) =>
      runOxlintScan(
        root,
        scan,
        batch.flatMap(({ paths }) => paths),
        cwd,
        env
      )
    )
  }
  const { command, prefixArgs } = resolveOxlintInvocation(root)
  const result = spawnSync(
    command,
    [...prefixArgs, ...scan.args, ...threadArguments(files.length), '--format', 'json', ...files],
    { cwd, env, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024, windowsHide: true }
  )
  if (result.error) {
    throw result.error
  }
  if (!result.stdout.trim()) {
    process.stderr.write(result.stderr)
    throw new Error(`${scan.label} failed before producing diagnostics.`)
  }
  return parseOxlintOutput(result.stdout, scan.label).diagnostics ?? []
}

/** ast-grep matches as Oxlint-shaped diagnostics. */
export function runAstGrepScan(root, files) {
  const batches = groupByPathLength(files.map((file) => ({ paths: [file] })))
  const matches = batches.flatMap((batch) =>
    scanAddedLineRules(
      root,
      batch.flatMap(({ paths }) => paths)
    )
  )
  return matches.map((match) => ({
    filename: match.file,
    code: `ast-grep(${match.ruleId})`,
    // CI allows no match of the other rules in these folders.
    wholeFile:
      match.severity !== 'hint' && AST_GREP_SCAN_PATHS.includes(match.file.split(/[\\/]/, 1)[0]),
    message: match.message,
    labels: [
      {
        span: {
          line: match.range.start.line + 1,
          offset: match.range.byteOffset.start,
          length: match.range.byteOffset.end - match.range.byteOffset.start
        }
      }
    ]
  }))
}

/** Apps compare the list's dates as text and never with a clock, so a wrong one must not land. */
export function isModelListDate(text) {
  const time = Date.parse(text)
  return time <= Date.now() + 3_600_000 && new Date(time).toISOString() === text
}

function modelListDateFailures(change) {
  const [now, before] = [change?.source, change?.baseSource].map(
    (text) => JSON.parse(text ?? '{}').updatedAt ?? ''
  )
  if (!change?.source || (isModelListDate(now) && now > before)) {
    return 0
  }
  console.error(
    `::error file=${MODEL_LIST}::Set "updatedAt" to the current time (${new Date().toISOString()}) in every change to this list.`
  )
  return 1
}

/** Prints growth findings and returns how many fail the run. */
function reportGrowth(root, comparisonBase, growth, fileCount) {
  const enforced = isGrowthEnforced()
  const grown = dropReverts(root, comparisonBase, growth, { mayFetch: enforced })
  const notInForce = new Set()
  let failures = 0
  for (const finding of grown) {
    const inForce = isGrowthEnforced(finding.enforcedFrom)
    const fails = inForce && finding.isRevert === false
    if (!inForce) {
      notInForce.add(finding.enforcedFrom ?? ENFORCED_FROM)
    }
    failures += Number(fails)
    const message =
      inForce && !fails
        ? `${finding.message} Only a warning: git could not read the history that would rule out a revert.`
        : finding.message
    printDiagnostic({ ...finding, message }, root, fails ? 'error' : 'warning')
  }
  console.log(`growth: ${grown.length} new finding(s) across ${fileCount} changed file(s).`)
  if (notInForce.size > 0) {
    console.error(
      `warning: Growth warnings above do not fail this run. In CI they fail pull requests opened from ${[...notInForce].sort().join(' or ')} on.`
    )
  }
  return failures
}

export function main(
  root = process.cwd(),
  requestedBase = process.argv.slice(2).find((argument) => argument !== '--')
) {
  const { comparisonBase, rangesByFile, changedFiles } = collectAddedLineRanges(root, requestedBase)
  const files = [...rangesByFile.keys()]
  const listOrSource = readChangedSources(root, comparisonBase, isCodeQualityInput, changedFiles)
  const changes = listOrSource.filter(({ file, basePath }) => (file ?? basePath) !== MODEL_LIST)
  let failures = modelListDateFailures(listOrSource.find(({ file }) => file === MODEL_LIST))

  // Includes deletions and rename sources; split code may no longer exist under current paths.
  const baseSources = changes.flatMap(({ basePath, baseSource }) =>
    baseSource === null ? [] : [{ file: basePath, source: baseSource }]
  )
  const baseBlocks = baseSources.map(({ source }) =>
    source.split(/\r?\n/).map(normalizeSourceLine).filter(Boolean)
  )
  const movedCodeMatcher = createMovedCodeMatcher(baseBlocks)
  const existingAssertionMatcher = createExistingTypeAssertionMatcher(baseSources)
  const fileCache = createFileCache()
  const sourceByFile = new Map(
    changes.flatMap(({ file, source }) => (file && source !== null ? [[file, source]] : []))
  )

  const ownFiles = [...sourceByFile.keys()].filter((file) => !isVendoredSource(file))

  for (const scan of OXLINT_SCANS) {
    const wholeFiles = ownFiles.filter((file) => scan.wholeFileIn?.test(file))
    const candidates = [...new Set([...files, ...wholeFiles])]
    const scanFiles = scan.selectFiles?.(candidates, { root, sourceByFile }) ?? candidates
    if (scanFiles.length === 0) {
      continue
    }
    const groups = scan.args.includes('--type-aware')
      ? typeAwareScanGroups(root, scanFiles)
      : [{ files: scanFiles, env: process.env }]
    const found = groups.flatMap((group) => runOxlintScan(root, scan, group.files, root, group.env))
    const diagnostics = found.filter(
      (diagnostic) =>
        !isSuppressedDiagnostic(diagnostic, root) &&
        !isCastingDirectiveUnusedWarning(diagnostic, root, fileCache) &&
        !isUnloadedPluginDirectiveUnusedWarning(diagnostic, root, scan.label, fileCache) &&
        ((wholeFiles.includes(normalizedDiagnosticPath(root, diagnostic.filename)) &&
          !ADDED_LINES_ONLY.has(diagnostic.code)) ||
          diagnosticTouchesAddedLines(
            diagnostic,
            rangesByFile,
            root,
            baseBlocks,
            movedCodeMatcher,
            existingAssertionMatcher,
            fileCache
          ))
    )
    for (const diagnostic of diagnostics) {
      printDiagnostic(diagnostic, root)
    }
    failures += diagnostics.length
    console.log(
      `${scan.label}: ${diagnostics.length} finding(s) across ${scanFiles.length} changed file(s).`
    )
  }

  // Lazy, so one scan that throws cannot hide what an earlier one found.
  const otherScans = {
    'ast-grep': () =>
      runAstGrepScan(root, ownFiles).filter(
        (diagnostic) =>
          diagnostic.wholeFile ||
          diagnosticTouchesAddedLines(
            diagnostic,
            rangesByFile,
            root,
            baseBlocks,
            movedCodeMatcher,
            undefined,
            fileCache
          )
      ),
    'casting SAFETY: rationale': () =>
      findCastingDirectivesMissingSafety(root, rangesByFile, fileCache)
  }
  for (const [label, scan] of Object.entries(otherScans)) {
    const diagnostics = scan()
    for (const diagnostic of diagnostics) {
      printDiagnostic(diagnostic, root)
    }
    failures += diagnostics.length
    console.log(
      `${label}: ${diagnostics.length} finding(s) across ${ownFiles.length} changed file(s).`
    )
  }

  if (files.length === 0) {
    // A pure move adds no line, yet it can put an unchanged import on the wrong side of a layer.
    failures += reportGrowth(root, comparisonBase, scanUpwardImportGrowth(changes), changes.length)
    console.log(
      `Changed-code quality gate: no added JavaScript or TypeScript lines since ${comparisonBase.slice(0, 12)}.`
    )
    return failures > 0 ? 1 : 0
  }

  const growth = [
    ...scanFunctionGrowth({
      root,
      // Not `files`: pure renames and deletion-only edits add no lines, but still move or cut functions.
      files: changes.flatMap(({ file }) => (file && isRootCodeQualityPath(file) ? file : [])),
      baseSources,
      runOxlintScan
    }),
    ...scanUpwardImportGrowth(changes),
    ...scanClassChainGrowth(root, changes)
  ]
  failures += reportGrowth(root, comparisonBase, growth, files.length)

  if (failures > 0) {
    console.error(
      `Changed-code quality gate failed with ${failures} finding(s) since ${comparisonBase.slice(0, 12)}.`
    )
    return 1
  }
  console.log(`Changed-code quality gate passed since ${comparisonBase.slice(0, 12)}.`)
  return 0
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  process.exit(main())
}
