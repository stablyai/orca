// Pin how the main-push lint reads oxlint output, renders untrusted paths and bounds PR attribution.
import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { logLine, logText, markdownText, pathId, renderLintSummary } from './main-push-report.mjs'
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
})
