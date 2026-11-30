// Pin how the main-push lint reads oxlint output, renders untrusted paths and bounds PR attribution.
import { readFileSync } from 'node:fs'
import process from 'node:process'
import { describe, expect, it } from 'vitest'
import {
  createReporter,
  indexTrackedPaths,
  reportAttribution,
  reportIncomplete,
  reportLongPaths,
  resolveReportedPaths
} from './ci-main-push-changed-lint.mjs'
import {
  logLine,
  logText,
  markdownText,
  escapedLength,
  formatBoundedPathList,
  formatPathRef,
  pathId,
  pathNotice,
  renderAttributionSummary,
  renderLintSummary,
  renderLongPathsSummary
} from './main-push-report.mjs'
import { collectBatchResults, parseGithubDiagnostics } from './oxlint-batches.mjs'
import {
  ATTRIBUTION_LIMITS,
  attributeFiles,
  choosePull,
  createGithubApi,
  describeAttribution
} from './push-attribution.mjs'

const PANE = 'src/renderer/src/components/browser-pane/stream-remote/remote-browser-page-pane.tsx'
const FINISHED =
  'Found 0 warnings and 1 error.\nFinished in 9ms on 3 files with 96 rules using 4 threads.\n'
const maxLines = (file) =>
  `::error file=${file},line=425,endLine=425,col=2,endColumn=2,title=eslint(max-lines)::${file}:425:2: File has too many lines (402).`

describe('main-push changed-file lint', () => {
  it('decodes oxlint annotations once, keeping file, rule and message', () => {
    const output = [
      maxLines(PANE),
      '::warning file=src/a%2Cb%253A.ts,line=1,endLine=1,col=1,endColumn=9,title=eslint(no-debugger)::src/a,b%253A.ts:1:1: 50%25 off%0Anext',
      '::error title=oxlint::Failed to parse configuration file.'
    ].join('\n')
    expect(parseGithubDiagnostics(output)).toEqual([
      {
        severity: 'error',
        file: PANE,
        line: 425,
        col: 2,
        rule: 'eslint(max-lines)',
        message: 'File has too many lines (402).'
      },
      {
        severity: 'warning',
        file: 'src/a,b%3A.ts',
        line: 1,
        col: 1,
        rule: 'eslint(no-debugger)',
        message: '50% off\nnext'
      },
      {
        severity: 'error',
        file: null,
        line: null,
        col: null,
        rule: 'oxlint',
        message: 'Failed to parse configuration file.'
      }
    ])
  })

  it('counts a batch only when oxlint finished it and explained any failure', () => {
    const lintExit = { failed: true, exitCode: 1, reason: 'exit code 1' }
    const result = collectBatchResults([
      { files: ['a.ts'], ...lintExit, output: `${maxLines(PANE)}\n${FINISHED}` },
      { files: ['b.ts'], failed: true, reason: 'killed by SIGABRT', output: 'thread panicked\n' },
      { files: ['c.ts'], failed: false, output: '' },
      { files: ['d.ts'], ...lintExit, output: FINISHED },
      // Nested configs drop "with N rules" from the Finished line.
      { files: ['e.ts'], failed: false, output: 'Finished in 32ms on 1 file using 18 threads.\n' },
      // A crash after some diagnostics: keep them, and still report the run as unfinished.
      {
        files: ['f.ts', 'g.ts'],
        failed: true,
        exitCode: 101,
        reason: 'exit code 101',
        output: `${maxLines('f.ts')}\n${FINISHED}`
      }
    ])
    expect(result.diagnostics.map((diagnostic) => diagnostic.file)).toEqual([PANE, 'f.ts'])
    expect(result.linted).toBe(4)
    expect(result.incomplete.map(({ files, reason }) => [files, reason])).toEqual([
      [['b.ts'], 'killed by SIGABRT'],
      [['c.ts'], 'no Finished line'],
      [['d.ts'], 'exit code 1 without a parsed lint error'],
      [['f.ts', 'g.ts'], 'exit code 101']
    ])
  })

  it('keeps an error two batches both report once', () => {
    // A Git-ignored touched file named in a later batch than the walk of its directory can repeat an error.
    const lintExit = { failed: true, exitCode: 1, reason: 'exit code 1' }
    const output = `${maxLines(PANE)}\n${FINISHED}`
    const result = collectBatchResults(
      [
        { files: ['.'], ...lintExit, output },
        { files: [PANE], ...lintExit, output }
      ],
      undefined,
      { overlap: [PANE] }
    )
    expect(result.diagnostics.map((diagnostic) => diagnostic.file)).toEqual([PANE])
    expect(result.errorCount).toBe(1)
  })

  it('keeps a diagnostic whose path holds a Unicode line separator', () => {
    const odd = 'a b.ts'
    const output = `${maxLines(odd)}\n${maxLines(PANE)}\n${FINISHED}`
    const result = collectBatchResults([
      { files: [odd, PANE], failed: true, exitCode: 1, reason: 'exit code 1', output }
    ])
    expect(result.diagnostics.map((diagnostic) => diagnostic.file)).toEqual([odd, PANE])
    expect(result.diagnostics[0].message).toBe('File has too many lines (402).')
    expect(result.incomplete).toEqual([])
  })

  it('keeps every untrusted path and message inside its own table cell and log line', () => {
    const hostile = [
      'a|b.ts',
      'tick`x`.ts',
      'new\nline.ts',
      '<img src=x>.ts',
      '*em* [l](u) #1 @u.ts',
      'back\\slash.ts',
      '::stop-commands::pause.ts',
      '  ::warning::x.ts',
      'a ##[group]b.ts'
    ]
    const diagnostics = hostile.map((file) => ({
      file,
      line: 1,
      col: 1,
      rule: 'r|`',
      message: `m|\n::error::x \`</pre>`
    }))
    const summary = renderLintSummary({
      range: 'a..b',
      scope: 'the files this push changed',
      candidates: hostile.length + 1,
      linted: hostile.length,
      diagnostics,
      incomplete: [{ files: ['x.ts'], output: '```\n</pre><b>raw</b>\n::error::y' }]
    })
    const rows = summary.split('\n').filter((line) => line.startsWith('| <code>'))
    expect(rows).toHaveLength(hostile.length)
    for (const [index, row] of rows.entries()) {
      expect(row.match(/\|/g)).toHaveLength(5)
      expect(row.startsWith(`| <code>${pathId(hostile[index])}</code> |`)).toBe(true)
      expect(row).not.toMatch(/[`*[\]@\\]|<(?!\/?code>)/)
    }
    expect(summary).toContain('<pre>\n```\n&lt;/pre&gt;&lt;b&gt;raw&lt;/b&gt;\n::error::y\n</pre>')
    expect(summary.match(/<\/pre>/g)).toHaveLength(1)
    for (const diagnostic of diagnostics) {
      expect(logLine(diagnostic)).not.toContain('\n')
      // The runner would read these as workflow commands.
      expect(logLine(diagnostic)).not.toMatch(/^\s*::|##\[/)
    }
    expect(logText('::stop-commands::pause.ts: changed')).toBe(
      '\\u003a:stop-commands::pause.ts: changed'
    )
    const bounded = markdownText('x'.repeat(600))
    expect(bounded).toContain('… &#40;123 more characters&#41;')
    expect(
      bounded.replace(/&#(\d+);/g, (_, code) => String.fromCharCode(Number(code)))
    ).toHaveLength(500)
  })

  it('stays under the 1 MiB step-summary limit and says what it left out', () => {
    const diagnostics = Array.from({ length: 20_000 }, (_, index) => ({
      file: `${'|'.repeat(80)}${index}.ts`,
      line: 1,
      col: 1,
      rule: 'eslint(max-lines)',
      message: '<'.repeat(400)
    }))
    const summary = renderLintSummary({
      range: 'a..b',
      scope: 's',
      candidates: 1,
      linted: 1,
      diagnostics,
      incomplete: []
    })
    expect(Buffer.byteLength(summary)).toBeLessThan(512 * 1024)
    expect(summary).toMatch(/\d+ more error\(s\) are not shown here/)
  })

  it('accepts only one merged PR into this repo and branch', () => {
    const scope = { repo: 'o/r', ref: 'main' }
    const pull = (number, overrides = {}) => ({
      number,
      merged_at: '2026-01-01',
      user: { login: `u${number}` },
      base: { ref: 'main', repo: { full_name: 'o/r' } },
      ...overrides
    })
    expect(choosePull([pull(1, { merged_at: null }), pull(2)], scope)).toEqual({
      status: 'merged',
      number: 2,
      author: 'u2'
    })
    expect(
      choosePull(
        [
          pull(1, { merged_at: null }),
          pull(3, { base: { ref: 'dev', repo: { full_name: 'o/r' } } })
        ],
        scope
      )
    ).toEqual({ status: 'none' })
    expect(
      choosePull([pull(4, { base: { ref: 'main', repo: { full_name: 'fork/r' } } })], scope)
    ).toEqual({ status: 'none' })
    expect(choosePull([pull(5), pull(6)], scope)).toEqual({ status: 'ambiguous', numbers: [5, 6] })
  })

  it('names only commits inside the push, looks each up once, and labels guesses', async () => {
    const inPush = {
      sha: 'a'.repeat(40),
      author: { login: 'ann' },
      commit: { message: 'fix (#7)' }
    }
    const later = {
      sha: 'b'.repeat(40),
      author: { login: 'bob' },
      commit: { message: 'tidy (#8)' }
    }
    const before = { sha: 'c'.repeat(40), author: { login: 'cy' }, commit: { message: 'old (#9)' } }
    const calls = []
    const api = async (path) => {
      calls.push(path)
      if (path.startsWith('compare/')) {
        return { total_commits: 2, commits: [inPush, later] }
      }
      if (path.startsWith('commits?')) {
        return path.includes('one.ts') ? [later, inPush, before] : [inPush, before]
      }
      if (path.startsWith(`commits/${inPush.sha}/pulls?`)) {
        return [
          {
            number: 7,
            merged_at: 'x',
            user: { login: 'ann' },
            base: { ref: 'main', repo: { full_name: 'o/r' } }
          }
        ]
      }
      throw new Error('GitHub API request failed (HTTP 502)')
    }
    const result = await attributeFiles(['one.ts', 'two.ts'], {
      base: 'base',
      head: 'head',
      repo: 'o/r',
      ref: 'main',
      api
    })
    expect(describeAttribution(result.get('one.ts'), 'main')).toBe(
      '2 commits: commit bbbbbbbbbb by @bob (PR lookup unavailable; its subject cites #8, unverified); #7 by @ann (aaaaaaaaaa)'
    )
    expect(describeAttribution(result.get('two.ts'), 'main')).toBe('#7 by @ann (aaaaaaaaaa)')
    expect(calls.filter((path) => path.includes('/pulls?'))).toHaveLength(2)
  })

  it('stops attribution at the first API failure and within its time budget', async () => {
    const files = Array.from({ length: 30 }, (_, index) => `f${index}.ts`)
    const scope = { base: 'b', head: 'h', repo: 'o/r', ref: 'main' }
    const compare = { total_commits: 1, commits: [{ sha: 'a'.repeat(40) }] }
    const reply = (body, status = 200) => Promise.resolve(Response.json(body, { status }))
    const attribute = (limits, fetchImpl) =>
      attributeFiles(files, {
        ...scope,
        api: createGithubApi({ GITHUB_REPOSITORY: 'o/r' }, limits, fetchImpl)
      })

    // An outage after the compare: the first failed history lookup ends every later one.
    const outageUrls = []
    const outage = await attribute(ATTRIBUTION_LIMITS, (url) => {
      outageUrls.push(url)
      return url.includes('/compare/') ? reply(compare) : reply({}, 503)
    })
    expect(outageUrls).toHaveLength(2)
    for (const file of ['f0.ts', 'f19.ts']) {
      expect(describeAttribution(outage.get(file), 'main')).toBe(
        'unknown (GitHub API request failed (HTTP 503))'
      )
    }
    expect(describeAttribution(outage.get('f20.ts'), 'main')).toBe(
      'unknown (only the first 20 looked-up paths are attributed)'
    )

    // A hang: one global budget, not a timeout per request, bounds the whole pass.
    let hung = 0
    const limits = { ...ATTRIBUTION_LIMITS, budgetMs: 200, requestTimeoutMs: 30_000 }
    const started = Date.now()
    const stalled = await attribute(limits, (url, { signal }) => {
      if (url.includes('/compare/')) {
        return reply(compare)
      }
      hung += 1
      return new Promise((_, reject) =>
        signal.addEventListener('abort', () => reject(signal.reason))
      )
    })
    expect(Date.now() - started).toBeLessThan(5_000)
    expect(hung).toBe(1)
    expect([...stalled.values()].every((entry) => entry.status === 'unavailable')).toBe(true)
  })

  it('gives every push its own run, so no push range is dropped', () => {
    const workflow = readFileSync(
      new URL('../../../../.github/workflows/main-push-lint.yml', import.meta.url),
      'utf8'
    ).replaceAll('\r\n', '\n')
    expect(workflow).not.toMatch(/^\s*concurrency:/m)
    expect(workflow).toMatch(/^on:\n {2}push:\n {4}branches: \[main\]$/m)
    expect(workflow).toContain('BEFORE_SHA: ${{ github.event.before }}')
  })

  it('plans on the bare runner and installs dependencies only when there is something to lint', () => {
    const workflow = readFileSync(
      new URL('../../../../.github/workflows/main-push-lint.yml', import.meta.url),
      'utf8'
    ).replaceAll('\r\n', '\n')
    const steps = workflow
      .slice(workflow.indexOf('    steps:'))
      .split(/\n {6}- /)
      .slice(1)
    expect(steps.map((step) => step.split('\n')[0])).toEqual([
      'uses: actions/checkout@v6',
      'name: Plan what this push lints',
      "if: steps.plan.outputs.lint == 'true'",
      'name: Lint files this push changed'
    ])
    expect(steps[1]).toContain('run: node config/scripts/ci/main-push-lint/plan-main-push-lint.mjs')
    expect(steps[2]).toContain('uses: ./.github/actions/install-node-dependencies')
    expect(steps[3]).toContain("if: steps.plan.outputs.lint == 'true'")
  })

  it('renders raw-byte and literal-backslash paths unambiguously in both full-path indexes', () => {
    const sameDisplay = `${'n'.repeat(121)}/bad\\xff.ts`
    const rawWithCtrl = `${'n'.repeat(121)}/##[\nbad\\xff.ts`
    const rawId = pathId(sameDisplay, { rawBytes: true })
    const rawCtrlId = pathId(rawWithCtrl, { rawBytes: true })
    const utf8Id = pathId(sameDisplay)
    const entries = new Map([
      [rawId, sameDisplay],
      [utf8Id, sameDisplay],
      [rawCtrlId, rawWithCtrl]
    ])
    const logLines = []
    reportLongPaths(entries, new Set(), { writeEscaped: (line) => logLines.push(line) })
    expect(logLines).toContain(`Full path ${rawId} (raw bytes): ${sameDisplay}`)
    expect(logLines).toContain(
      `Full path ${utf8Id} (${sameDisplay.length} chars): ${sameDisplay.replaceAll('\\', '\\\\')}`
    )
    expect(logLines).toContain(
      `Full path ${rawCtrlId} (raw bytes): ${'n'.repeat(121)}/##\\x5b\\x0abad\\xff.ts`
    )
    const table = renderLongPathsSummary(entries)
    expect(table).toContain(
      `| <code>${rawId}</code> | raw bytes: <code>${'n'.repeat(121)}/bad&#92;xff.ts</code> |`
    )
    expect(table).toContain(
      `| <code>${utf8Id}</code> | <code>${'n'.repeat(121)}/bad&#92;&#92;xff.ts</code> |`
    )
    expect(table).toContain(
      `| <code>${rawCtrlId}</code> | raw bytes: <code>${'n'.repeat(121)}/&#35;&#35;&#91;&#92;x0abad&#92;xff.ts</code> |`
    )
  })

  it('does not reserve path IDs for rows or log lines rejected by byte budgets', () => {
    // 1. Failure table: rejected rows do not pollute caller's assignedIds.
    const diagIds = new Map()
    const diagnostics = Array.from({ length: 200 }, (_, i) => ({
      file: `${'f'.repeat(130)}-${i}.ts`,
      line: 1,
      col: 1,
      rule: 'r',
      message: '!'.repeat(500)
    }))
    const lintSummary = renderLintSummary({
      range: 'a..b',
      scope: 's',
      candidates: 200,
      linted: 200,
      diagnostics,
      incomplete: [],
      assignedIds: diagIds
    })
    const admittedFailureRows = lintSummary
      .split('#### Full paths')[0]
      .split('\n')
      .filter((line) => line.startsWith('| <code>p-')).length
    expect(admittedFailureRows).toBeGreaterThan(0)
    expect(admittedFailureRows).toBeLessThan(200)
    expect(diagIds.size).toBe(admittedFailureRows)
    expect(diagIds.has(pathId(diagnostics[admittedFailureRows].file))).toBe(false)

    // 2. Attribution table: omitted rows and their cited refs stay out of caller's assignedIds.
    const attrIds = new Map()
    const attrRows = Array.from({ length: 120 }, (_, i) => {
      const citedPath = `${'c'.repeat(130)}-${i}.json`
      const citedId = pathId(citedPath)
      return {
        file: `${'a'.repeat(130)}-${i}.ts`,
        description: `${'!'.repeat(450)} [${citedId}]`,
        longPaths: new Map([[citedId, citedPath]])
      }
    })
    const attrSummary = renderAttributionSummary(attrRows, { assignedIds: attrIds })
    const admittedAttrRows = attrSummary
      .split('#### Full paths')[0]
      .split('\n')
      .filter((line) => line.startsWith('| <code>p-')).length
    expect(admittedAttrRows).toBeGreaterThan(0)
    expect(admittedAttrRows).toBeLessThan(120)
    expect(attrIds.has(pathId(attrRows[admittedAttrRows].file))).toBe(false)
    expect(attrIds.has(pathId(`${'c'.repeat(130)}-${admittedAttrRows}.json`))).toBe(false)

    // 3. Incomplete log line rejected by log budget does not reserve path IDs.
    const incompleteIds = new Map()
    const incompletePaths = new Map()
    const reporter = createReporter({})
    const origWrite = process.stdout.write
    process.stdout.write = () => true
    try {
      for (let i = 0; i < 300; i += 1) {
        reporter.log('x'.repeat(1_000))
      }
      const rejectedFile = `${'i'.repeat(140)}/rejected.ts`
      const logged = reportIncomplete(
        [{ files: [rejectedFile], reason: 'exit code 2', output: '' }],
        reporter,
        incompletePaths,
        incompleteIds
      )
      expect(logged).toBe(0)
      expect(incompletePaths.size).toBe(0)
      expect(incompleteIds.size).toBe(0)
    } finally {
      process.stdout.write = origWrite
    }
  })

  it('preserves distinct raw-byte candidates in backslashIndex and avoids reserving IDs for omitted attribution rows', async () => {
    // 1. NUL-delimited tracked path buffers with UTF-8 U+FFFD slash path + two raw-byte backslash paths (0xFE and 0xFF).
    const dir = 'd'.repeat(125)
    const idx = indexTrackedPaths([
      Buffer.from(`${dir}/bad\uFFFD/x.ts`, 'utf8'),
      Buffer.concat([Buffer.from(`${dir}/bad`), Buffer.from([0xfe]), Buffer.from('\\x.ts')]),
      Buffer.concat([Buffer.from(`${dir}/bad`), Buffer.from([0xff]), Buffer.from('\\x.ts')])
    ])
    const diag = { file: `${dir}/bad\uFFFD/x.ts`, line: 1, col: 1, rule: 'r', message: 'm' }
    resolveReportedPaths([diag], idx)
    expect(diag.ambiguous).toHaveLength(3)
    const reg = new Map()
    const notice = pathNotice(diag, reg)
    expect(notice).toContain('3 tracked match(es):')
    expect(reg.size).toBe(3)
    const logLines = []
    reportLongPaths(reg, new Set(), { writeEscaped: (line) => logLines.push(line) })
    expect(logLines).toHaveLength(3)
    expect(logLines.filter((line) => line.includes('(raw bytes)'))).toHaveLength(2)
    expect(logLines.some((line) => line.endsWith(`${dir}/bad\\xfe\\\\x.ts`))).toBe(true)
    expect(logLines.some((line) => line.endsWith(`${dir}/bad\\xff\\\\x.ts`))).toBe(true)
    const summaryIdx = renderLongPathsSummary(reg)
    expect(summaryIdx.match(/raw bytes: <code>/g)).toHaveLength(2)

    // 1b. Non-UTF-8 paths without a backslash are also indexed, and short raw candidates use raw-aware IDs without double escaping.
    const slashIdx = indexTrackedPaths([
      Buffer.from('bad\uFFFD/x.ts', 'utf8'),
      Buffer.concat([Buffer.from('bad'), Buffer.from([0xff]), Buffer.from('/x.ts')]),
      Buffer.concat([Buffer.from('bad'), Buffer.from([0xff]), Buffer.from('\\x.ts')])
    ])
    const shortDiag = { file: 'bad\uFFFD/x.ts', line: 1, col: 1, rule: 'r', message: 'm' }
    resolveReportedPaths([shortDiag], slashIdx)
    expect(shortDiag.ambiguous).toHaveLength(3)
    const shortReg = new Map()
    const shortNotice = pathNotice(shortDiag, shortReg)
    expect(shortNotice).not.toContain('\\\\xff')
    expect(shortNotice).toContain('(raw bytes)')
    const shortLogs = []
    reportLongPaths(shortReg, new Set(), { writeEscaped: (line) => shortLogs.push(line) })
    expect(shortLogs.some((line) => line.endsWith('(raw bytes): bad\\xff/x.ts'))).toBe(true)
    expect(shortLogs.some((line) => line.endsWith('(raw bytes): bad\\xff\\\\x.ts'))).toBe(true)
    const shortSummary = renderLongPathsSummary(shortReg)
    expect(shortSummary).toContain('raw bytes: <code>bad&#92;xff/x.ts</code>')
    expect(shortSummary).toContain('raw bytes: <code>bad&#92;xff&#92;&#92;x.ts</code>')

    // 1c. Long raw-byte path in incomplete batches uses `[id] (raw bytes)` without splitting `\xff`,
    //     and logLine keeps distinct >120-char rules intact when they fit with a message excerpt.
    const splitRaw = `${'a'.repeat(46)}\\xff${'b'.repeat(100)}.ts`
    const splitRawId = pathId(splitRaw, { rawBytes: true })
    const splitSummary = renderLintSummary({
      range: 'a..b',
      scope: 's',
      candidates: 1,
      linted: 0,
      diagnostics: [],
      incomplete: [{ files: [splitRaw], ran: false, unpassable: true, reason: 'raw', output: '' }]
    })
    expect(splitSummary).toContain(`&#91;${splitRawId}&#93; &#40;raw bytes&#41;`)
    expect(splitSummary).not.toContain('&#92;&#92;x…')
    expect(splitSummary).toContain(
      `raw bytes: <code>${'a'.repeat(46)}&#92;xff${'b'.repeat(100)}.ts</code>`
    )
    const tinyRaw5 = formatPathRef('\\xff.ts', 5, undefined, { rawBytes: true })
    const tinyRaw6 = formatPathRef('\\xff.ts', 6, undefined, { rawBytes: true })
    const tinyRawReg = new Map()
    const tinyRaw8 = formatPathRef('\\xff.ts', 8, tinyRawReg, { rawBytes: true })
    const tinyRaw10 = formatPathRef('\\xff.ts', 10, tinyRawReg, { rawBytes: true })
    expect([
      tinyRaw5,
      escapedLength(tinyRaw5),
      tinyRaw6,
      escapedLength(tinyRaw6),
      tinyRaw8,
      tinyRaw10,
      tinyRawReg.size
    ]).toEqual(['…', 1, '\\xff…', 6, '\\xff.ts', '\\xff.ts', 0])
    expect(
      formatBoundedPathList(['\\xff.ts'], { maxChars: 5, maxCount: 1, rawBytes: true })
    ).toEqual({ text: '…', shown: 1, omitted: 0 })

    // 1d. Short raw-byte paths still get a labeled raw ID + index entry so they stay distinct from literal UTF-8 `\xff`.
    const shortRawText = 'bad\\xff.ts'
    const shortRawId = pathId(shortRawText, { rawBytes: true })
    const shortRawReg = new Map()
    const shortRawIds = new Map()
    expect(
      formatPathRef(shortRawText, 120, shortRawReg, { rawBytes: true, assignedIds: shortRawIds })
    ).toBe(`[${shortRawId}] (raw bytes)`)
    expect(formatPathRef(shortRawText, 120, shortRawReg, { assignedIds: shortRawIds })).toBe(
      shortRawText
    )
    expect(shortRawReg.get(shortRawId)).toBe(shortRawText)
    const mixedBatches = [
      { files: [shortRawText], ran: false, unpassable: true, reason: 'raw', output: '' },
      { files: [shortRawText], ran: false, reason: 'could not run oxlint', output: '' }
    ]
    const mixedSummary = renderLintSummary({
      range: 'a..b',
      scope: 's',
      candidates: 2,
      linted: 0,
      diagnostics: [],
      incomplete: mixedBatches
    })
    expect(mixedSummary).toContain(`&#91;${shortRawId}&#93; &#40;raw bytes&#41;`)
    expect(mixedSummary).toContain(
      `| <code>${shortRawId}</code> | raw bytes: <code>bad&#92;xff.ts</code> |`
    )
    expect(mixedSummary).toContain('Paths (1): <code>bad&#92;&#92;xff.ts</code>')
    const mixedLogs = []
    const mixedReg = new Map()
    const mixedIds = new Map()
    reportIncomplete(
      mixedBatches,
      {
        error: () => {},
        log: (line) => {
          mixedLogs.push(logText(line))
          return true
        }
      },
      mixedReg,
      mixedIds
    )
    reportLongPaths(mixedReg, new Set(), { writeEscaped: (line) => mixedLogs.push(line) })
    expect(mixedLogs).toContain(`Not linted: [${shortRawId}] (raw bytes)`)
    expect(mixedLogs).toContain('Not linted: bad\\\\xff.ts')
    expect(mixedLogs).toContain(`Full path ${shortRawId} (raw bytes): ${shortRawText}`)

    const ruleA = `plugin(${'r'.repeat(120)}-a)`
    const ruleB = `plugin(${'r'.repeat(120)}-b)`
    const lineA = logLine({
      file: 'a.ts',
      line: 1,
      col: 1,
      rule: ruleA,
      message: 'm'.repeat(1_100)
    })
    const lineB = logLine({
      file: 'a.ts',
      line: 1,
      col: 1,
      rule: ruleB,
      message: 'm'.repeat(1_100)
    })
    expect(lineA).toContain(ruleA)
    expect(lineB).toContain(ruleB)
    expect(lineA).not.toBe(lineB)
    expect(lineA.length).toBeLessThanOrEqual(1_000)

    // 2. reportAttribution does not reserve candidate IDs for rows rejected by both log and summary budgets.
    const liveIds = new Map()
    const manyAmbiguous = Array.from({ length: 1_500 }, (_, i) => {
      const f = `${'m'.repeat(130)}-${i}/a.ts`
      const c1 = `${'m'.repeat(130)}-${i}/a\\b.ts`
      return { file: f, line: 1, col: 1, rule: 'r', message: 'm', ambiguous: [f, c1] }
    })
    const origWrite = process.stdout.write
    process.stdout.write = () => true
    try {
      await reportAttribution({
        diagnostics: manyAmbiguous,
        plan: { base: 'a'.repeat(40), head: 'b'.repeat(40), scope: 's', touched: [], policies: [] },
        env: {},
        reporter: createReporter({}),
        logLongPaths: new Map(),
        reportedLogPaths: new Set(),
        loggedLongPathIds: new Set(),
        longPathLogBudget: { used: 0, limit: 2 * 1024 * 1024, omitted: 0 },
        seenLongPaths: new Set(),
        assignedIds: liveIds
      })
    } finally {
      process.stdout.write = origWrite
    }
    const lastCand = `${'m'.repeat(130)}-1499/a\\b.ts`
    expect(liveIds.has(pathId(lastCand))).toBe(false)
    expect(liveIds.has(pathId(`${'m'.repeat(130)}-0/a\\b.ts`))).toBe(true)
  })
})
