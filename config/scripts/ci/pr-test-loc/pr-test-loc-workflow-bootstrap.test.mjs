import { spawnSync } from 'node:child_process'
import {
  chmodSync,
  existsSync,
  mkdirSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  rmSync,
  writeFileSync
} from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { parse } from 'yaml'

const projectDir = resolve(import.meta.dirname, '../../../..')
const step = parse(readFileSync(join(projectDir, '.github/workflows/pr-test-loc.yml'), 'utf8')).jobs
  .loc.steps[0]
const SCRIPTS = ['pr-test-loc-table.mjs', 'pr-test-loc-summary.mjs']
const tempDirs = []

afterEach(() => {
  while (tempDirs.length > 0) {
    rmSync(tempDirs.pop(), { recursive: true, force: true })
  }
})

// Replays a canned `gh api -i` transcript per script: status line, CRLF headers, blank line, body.
const STUB_GH = `#!/usr/bin/env bash
for arg in "$@"; do
  case "$arg" in repos/*) script="\${arg##*/scripts/}"; script="\${script%%\\?*}";; esac
done
cat "$STUB_GH_DIR/$script.http" 2>/dev/null
if [ -f "$STUB_GH_DIR/$script.stderr" ]; then cat "$STUB_GH_DIR/$script.stderr" >&2; exit 1; fi
`

const STUB_FETCH = `
const replies = [
  { body: [{ filename: 'src/a.ts', additions: 2, deletions: 0 }] },
  { body: { body: '' } },
  { body: {} }
]
globalThis.fetch = async () => {
  const next = replies.shift()
  return new Response(JSON.stringify(next.body), { status: 200 })
}
`

function transcript(status, headers, body) {
  const lines = Object.entries(headers).map(([name, value]) => `${name}: ${value}\r\n`)
  return `HTTP/1.1 ${status} X\n${lines.join('')}\r\n${body}`
}

const trustedPayload = (script) =>
  transcript(
    200,
    { 'X-Ratelimit-Remaining': '900' },
    readFileSync(join(projectDir, '.github/scripts', script), 'utf8')
  )

const FAILURES = {
  exhausted403: {
    http: transcript(
      403,
      { 'X-Ratelimit-Remaining': '0', 'X-Github-Request-Id': 'REQ:1' },
      '{"message":"API rate limit exceeded for installation."}'
    ),
    stderr: 'gh: API rate limit exceeded for installation. (HTTP 403)\n'
  },
  bare429: { http: transcript(429, {}, '{}'), stderr: 'gh: HTTP 429\n' },
  permission403: {
    http: transcript(
      403,
      { 'X-Ratelimit-Remaining': '812' },
      '{"message":"Resource not accessible by integration"}'
    ),
    stderr: 'gh: Resource not accessible by integration (HTTP 403)\n'
  },
  // Unstructured text with no HTTP response must not turn green.
  unstructuredRateLimitText: { http: '', stderr: 'error connecting: rate limit proxy reset\n' }
}

function runBootstrap(failures = {}) {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pr-test-loc-bootstrap-')))
  tempDirs.push(dir)
  const stubDir = join(dir, 'gh')
  const binDir = join(dir, 'bin')
  const runnerTemp = join(dir, 'runner-temp')
  for (const path of [stubDir, binDir, runnerTemp]) {
    mkdirSync(path)
  }
  writeFileSync(join(binDir, 'gh'), STUB_GH)
  chmodSync(join(binDir, 'gh'), 0o755)
  writeFileSync(join(dir, 'stub-fetch.mjs'), STUB_FETCH)
  writeFileSync(join(dir, 'step.sh'), step.run)
  writeFileSync(join(dir, 'summary.md'), '')
  for (const script of SCRIPTS) {
    const failure = failures[script]
    writeFileSync(join(stubDir, `${script}.http`), failure?.http ?? trustedPayload(script))
    if (failure != null) {
      writeFileSync(join(stubDir, `${script}.stderr`), failure.stderr)
    }
  }
  const result = spawnSync(
    'bash',
    ['--noprofile', '--norc', '-eo', 'pipefail', join(dir, 'step.sh')],
    {
      encoding: 'utf8',
      env: {
        PATH: `${binDir}:${process.env.PATH}`,
        ...step.env,
        GITHUB_REPOSITORY: 'o/r',
        GITHUB_TOKEN: 't',
        GH_TOKEN: 't',
        PR_NUMBER: '7',
        TRUSTED_REF: 'main',
        RUNNER_TEMP: runnerTemp,
        GITHUB_STEP_SUMMARY: join(dir, 'summary.md'),
        NODE_OPTIONS: `--import ${join(dir, 'stub-fetch.mjs')}`,
        STUB_GH_DIR: stubDir
      }
    }
  )
  return { ...result, runnerTemp, summary: readFileSync(join(dir, 'summary.md'), 'utf8') }
}

describe.skipIf(process.platform === 'win32')('pr-test-loc workflow bootstrap', () => {
  it('decodes both trusted scripts byte-for-byte and runs the summary', () => {
    const result = runBootstrap()
    expect(result.status).toBe(0)
    for (const script of SCRIPTS) {
      expect(readFileSync(join(result.runnerTemp, script), 'utf8')).toBe(
        readFileSync(join(projectDir, '.github/scripts', script), 'utf8')
      )
    }
    expect(result.stdout).toContain('Updated LoC header on PR #7.')
  })

  it.each(SCRIPTS)('turns only an evidenced throttle green while loading %s', (script) => {
    for (const failure of [FAILURES.exhausted403, FAILURES.bare429]) {
      const result = runBootstrap({ [script]: failure })
      expect(result.status).toBe(0)
      expect(result.stdout).toMatch(/^::warning title=PR test LoC skipped::Counting was skipped/m)
      expect(result.stdout).not.toContain('Updated LoC header')
      expect(result.summary).toContain('may be stale or absent')
    }

    for (const failure of [FAILURES.permission403, FAILURES.unstructuredRateLimitText]) {
      const result = runBootstrap({ [script]: failure })
      expect(result.status).toBe(1)
      expect(result.stdout).toMatch(/^::error title=PR test LoC bootstrap failed::loading /m)
      expect(result.stdout).not.toContain('::warning')
      expect(existsSync(join(result.runnerTemp, 'pr-test-loc-summary.mjs'))).toBe(false)
    }
  })
})
