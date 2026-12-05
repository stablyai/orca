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
import { pathToFileURL } from 'node:url'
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

const trustedSource = (script) => readFileSync(join(projectDir, '.github/scripts', script), 'utf8')
const trustedPayload = (script) =>
  transcript(
    200,
    {
      'Content-Length': String(Buffer.byteLength(trustedSource(script))),
      'X-Ratelimit-Remaining': '900'
    },
    trustedSource(script)
  )

const lengthlessPayload = (script) =>
  transcript(200, { 'X-Ratelimit-Remaining': '900' }, trustedSource(script))

// Wraps the real tail: for the chosen slot it writes a plausible partial copy, then fails.
const FAILING_TAIL = `#!/usr/bin/env bash
case "\${!#}" in
  *"/$STUB_TAIL_FAIL_FOR.http") "$REAL_TAIL" "$@" | head -c 64; exit 1 ;;
esac
exec "$REAL_TAIL" "$@"
`
// Looked up only when a POSIX run injects a copy failure; module collection must never spawn.
function resolveRealTail() {
  const lookup = spawnSync('bash', ['-c', 'command -v tail'], { encoding: 'utf8' })
  const path = lookup.stdout?.trim()
  if (lookup.error != null || lookup.status !== 0 || !path) {
    throw new Error(
      `cannot resolve tail for fault injection: ${lookup.error?.message ?? (lookup.stderr?.trim() || `exit ${lookup.status}`)}`
    )
  }
  return path
}

const ghFailed = (http, stderr = 'gh: request failed\n') => ({ http, stderr })

// Each green case carries exactly one independent throttle signal.
const THROTTLES = {
  exhausted403: ghFailed(
    transcript(403, { 'X-Ratelimit-Remaining': '0', 'X-Github-Request-Id': 'REQ:1' }, '{}')
  ),
  bare429: ghFailed(transcript(429, {}, '{}')),
  retryAfter403: ghFailed(transcript(403, { 'Retry-After': '30' }, '{}')),
  message403: ghFailed(
    transcript(403, {}, '{"message":"You have exceeded a secondary rate limit."}')
  ),
  completePrimaryMessage403: ghFailed(
    jsonError403('{"message":"API rate limit exceeded for installation."}')
  )
}

// A GitHub JSON error body with an exact Content-Length, optionally misreported.
function jsonError403(json, contentLength = Buffer.byteLength(json)) {
  return transcript(403, { 'Content-Length': String(contentLength) }, json)
}

const RED = {
  incidentalPhrase403: ghFailed(
    jsonError403('{"message":"Resource not accessible; see the rate limit docs"}')
  ),
  incompleteBody403: ghFailed(
    jsonError403('{"message":"API rate limit exceeded for installation."}', 400)
  ),
  nonJsonBody403: ghFailed(jsonError403('API rate limit exceeded for installation.')),
  messageNotAField403: ghFailed(jsonError403('{"error":"API rate limit exceeded"}')),
  permission403: ghFailed(
    transcript(
      403,
      { 'X-Ratelimit-Remaining': '812' },
      '{"message":"Resource not accessible by integration"}'
    )
  ),
  noResponseRateLimitText: ghFailed('', 'error connecting: rate limit proxy reset\n'),
  noStatusLine: ghFailed('HTTP 403 rate limit\r\n\r\n{"message":"rate limit"}'),
  unterminatedHeaders: ghFailed('HTTP/1.1 403 X\nX-Ratelimit-Remaining: 0\r\n'),
  malformedRemaining: ghFailed(transcript(403, { 'X-Ratelimit-Remaining': '0,' }, '{}')),
  malformedRetryAfter: ghFailed(transcript(403, { 'Retry-After': '5s' }, '{}')),
  transferFailure: ghFailed(transcript(200, {}, 'export const partial = 1\n')),
  emptyPayload: { http: transcript(200, { 'Content-Length': '0' }, '') },
  truncatedPayload: {
    http: transcript(200, { 'Content-Length': '9000' }, 'export const partial = 1\n')
  }
}

function runBootstrap(failures = {}, { failTailFor } = {}) {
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
  const realTail = failTailFor == null ? undefined : resolveRealTail()
  if (failTailFor != null) {
    writeFileSync(join(binDir, 'tail'), FAILING_TAIL)
    chmodSync(join(binDir, 'tail'), 0o755)
  }
  writeFileSync(join(dir, 'stub-fetch.mjs'), STUB_FETCH)
  writeFileSync(join(dir, 'step.sh'), step.run)
  writeFileSync(join(dir, 'summary.md'), '')
  for (const script of SCRIPTS) {
    const failure = failures[script]
    writeFileSync(join(stubDir, `${script}.http`), failure?.http ?? trustedPayload(script))
    if (failure?.stderr != null) {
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
        NODE_OPTIONS: `--import ${pathToFileURL(join(dir, 'stub-fetch.mjs')).href}`,
        STUB_GH_DIR: stubDir,
        STUB_TAIL_FAIL_FOR: failTailFor ?? '',
        ...(realTail == null ? {} : { REAL_TAIL: realTail })
      }
    }
  )
  return { ...result, runnerTemp, summary: readFileSync(join(dir, 'summary.md'), 'utf8') }
}

// Imports this module in a child faked as win32 with no bash on PATH, vitest stubbed to record collection,
// and every child_process entry point trapped: collection must skip the suite without spawning anything.
const COLLECTION_PRELOAD = `
import { createRequire, registerHooks, syncBuiltinESMExports } from 'node:module'
const require = createRequire(import.meta.url)
const childProcess = require('node:child_process')
globalThis.__spawns = []
for (const name of ['spawn', 'spawnSync', 'exec', 'execSync', 'execFile', 'execFileSync', 'fork']) {
  childProcess[name] = (...args) => {
    globalThis.__spawns.push(name + ' ' + String(args[0]))
    throw new Error(name + ' called during collection')
  }
}
syncBuiltinESMExports()
Object.defineProperty(process, 'platform', { value: 'win32' })
const vitestStub = \`
const suites = (globalThis.__suites = [])
const record = (name, skipped, factory) => {
  suites.push({ name, skipped })
  factory?.()
}
const it = () => {}
it.each = () => () => {}
const describe = (name, factory) => record(name, false, factory)
describe.skipIf = (condition) => (name, factory) => record(name, Boolean(condition), factory)
export { describe, it }
export const afterEach = () => {}
export const expect = () => {}
\`
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === 'vitest') {
      return { url: 'data:text/javascript,' + encodeURIComponent(vitestStub), shortCircuit: true }
    }
    return nextResolve(specifier, context)
  }
})
`

it('collects on win32 without bash by skipping the suite and spawning nothing', () => {
  const dir = realpathSync(mkdtempSync(join(tmpdir(), 'pr-test-loc-collection-')))
  tempDirs.push(dir)
  const emptyPath = join(dir, 'no-bash')
  mkdirSync(emptyPath)
  writeFileSync(join(dir, 'preload.mjs'), COLLECTION_PRELOAD)
  const result = spawnSync(
    process.execPath,
    [
      '--import',
      pathToFileURL(join(dir, 'preload.mjs')).href,
      '--input-type=module',
      '-e',
      'await import(process.argv[1]); console.log(JSON.stringify({ spawns: globalThis.__spawns, suites: globalThis.__suites }))',
      import.meta.url
    ],
    { encoding: 'utf8', env: { PATH: emptyPath } }
  )
  expect(result.stderr).toBe('')
  expect(result.status).toBe(0)
  const collected = JSON.parse(result.stdout)
  expect(collected.spawns).toEqual([])
  expect(collected.suites).toContainEqual({ name: 'pr-test-loc workflow bootstrap', skipped: true })
})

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

  it('accepts complete lengthless 200 payloads byte-for-byte', () => {
    const result = runBootstrap(
      Object.fromEntries(SCRIPTS.map((script) => [script, { http: lengthlessPayload(script) }]))
    )
    expect(result.status).toBe(0)
    for (const script of SCRIPTS) {
      expect(readFileSync(join(result.runnerTemp, script), 'utf8')).toBe(trustedSource(script))
    }
    expect(result.stdout).toContain('Updated LoC header on PR #7.')
  })

  it.each(SCRIPTS)(
    'loading %s: a failed lengthless copy stays red and leaves no partial module',
    (script) => {
      const result = runBootstrap(
        { [script]: { http: lengthlessPayload(script) } },
        { failTailFor: script }
      )
      expect(result.status).toBe(1)
      expect(result.stdout).toMatch(
        new RegExp(
          `^::error title=PR test LoC bootstrap failed::loading ${script} from main: could not extract the payload`,
          'm'
        )
      )
      expect(result.stdout).not.toContain('Updated LoC header')
      expect(existsSync(join(result.runnerTemp, script))).toBe(false)
    }
  )

  // One test per stage and case: each spawns bash (and sometimes node), so a combined loop outruns the per-test timeout.
  const perStage = (cases) =>
    SCRIPTS.flatMap((script) =>
      Object.entries(cases).map(([label, failure]) => [script, label, failure])
    )

  it.each(perStage(THROTTLES))(
    'loading %s: %s is an authoritative throttle (green)',
    (script, _label, failure) => {
      const result = runBootstrap({ [script]: failure })
      expect(result.status).toBe(0)
      expect(result.stdout).toMatch(/^::warning title=PR test LoC skipped::Counting was skipped/m)
      expect(result.stdout).not.toContain('Updated LoC header')
      expect(result.summary).toContain('may be stale or absent')
    }
  )

  it.each(perStage(RED))('loading %s: %s stays red', (script, _label, failure) => {
    const result = runBootstrap({ [script]: failure })
    expect(result.status).toBe(1)
    expect(result.stdout).toMatch(/^::error title=PR test LoC bootstrap failed::loading /m)
    expect(result.stdout).not.toContain('::warning')
    expect(result.stdout).not.toContain('Updated LoC header')
    expect(existsSync(join(result.runnerTemp, script))).toBe(false)
  })
})
