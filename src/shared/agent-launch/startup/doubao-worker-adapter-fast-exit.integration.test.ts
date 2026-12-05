// Real-process fast-exit acceptance for the production doubao adapter.
//
// xiha review round 8 (msg_1c158072983b): the adapter used to spawn first and await module
// imports before attaching its 'error'/'exit' listeners — a window in which an instantly-dying
// CLI could fire events with no handler and the adapter would drain its loop and exit 0 while
// reporting nothing. The fix makes everything between spawn() and listener attachment
// synchronous (static top-level imports, no await in the window). These tests verify the
// REAL adapter process (spawned as a child, exactly like production), not a handwritten
// receipt: instant exit 0, instant nonzero exit, and a missing command — each must produce
// the adapter's true exit status, a complete nonce marker on stderr, AND a matching receipt
// file naming this test's ORCA_TERMINAL_HANDLE. The instant cases are repeated to stress
// the former race window. A test-only preload also delays reads from a real child pipe until
// after exit, covering the separate exit-vs-stream-close race without fabricating process events.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const adapterPath = fileURLToPath(new URL('./doubao-worker-adapter.mjs', import.meta.url))
beforeEach(() => {
  const evidence = resolve('tmp-evidence', 'doubao-adapter-fast-exit')
  mkdirSync(evidence, { recursive: true })
  const root = mkdtempSync(join(evidence, 'case-'))
  vi.stubEnv('TMPDIR', root)
  vi.stubEnv('TEMP', root)
  vi.stubEnv('TMP', root)
})

function newCaseDir(name: string): string {
  return mkdtempSync(join(tmpdir(), `orca-adapter-fastexit-${name}-`))
}
afterEach(() => vi.unstubAllEnvs())

interface RunResult {
  code: number
  stderr: string
  stderrBytes: Buffer
  stdout: string
}

function runAdapter(env: Record<string, string>, timeoutMs = 20_000, preloadPath?: string): Promise<RunResult> {
  // Only OS process-launch essentials and case-local temp paths reach the fictional CLI.
  // Never inherit a real report command, credentials or NODE_OPTIONS hooks.
  const launchEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|systemroot|windir|comspec|pathext|tmpdir|temp|tmp)$/i.test(key)
  ))
  return new Promise((resolve, reject) => {
    const nodeArgs = preloadPath ? ['--import', pathToFileURL(preloadPath).href, adapterPath] : [adapterPath]
    const child = spawn(process.execPath, nodeArgs, {
      env: { ...launchEnv, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    let stdout = ''
    const stderrChunks: Buffer[] = []
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`adapter did not exit within ${timeoutMs}ms`))
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderrChunks.push(chunk) })
    child.on('error', reject)
    child.on('close', (code) => {
      clearTimeout(timer)
      const stderrBytes = Buffer.concat(stderrChunks)
      resolve({ code: code ?? -1, stderr: stderrBytes.toString('utf8'), stderrBytes, stdout })
    })
  })
}

// Keep the real process and pipes; delay reads so the child exits with stderr still buffered.
// This schedules a real stream boundary rather than replacing spawn with an event-emitter fake.
function bufferStderrUntilExit(dir: string): string {
  const preload = join(dir, 'buffer-real-stderr.mjs')
  writeFileSync(preload, `
import childProcess from 'node:child_process'
import { syncBuiltinESMExports } from 'node:module'
const spawn = childProcess.spawn
childProcess.spawn = (...args) => {
  const child = spawn(...args)
  const stderr = child.stderr
  const resume = stderr.resume.bind(stderr)
  let released = false
  stderr.resume = () => released ? resume() : stderr
  child.once('exit', () => setImmediate(() => {
    released = true
    resume()
  }))
  return child
}
syncBuiltinESMExports()
`)
  return preload
}

const NONCE_PATTERN = /orca-doubao-adapter\[([0-9a-f]{16})\]: cli exited \(code (\d+)\)/

function readReceipt(nonce: string): Record<string, unknown> {
  const dir = join(tmpdir(), 'orca-doubao-adapter-exit')
  return JSON.parse(readFileSync(join(dir, `${nonce}.json`), 'utf8')) as Record<string, unknown>
}

/** One fast-exit case: adapter must exit with the CLI's real code and bind marker + receipt. */
async function expectFastExit(cliCommand: string, expectedCode: number, handle: string): Promise<void> {
  const startedAt = Date.now()
  const result = await runAdapter({
    ORCA_DOUBAO_PREFILL: 'fast-exit probe task',
    ORCA_DOUBAO_CLI: cliCommand,
    ORCA_TERMINAL_HANDLE: handle
  })
  expect(result.code).toBe(expectedCode)
  const match = NONCE_PATTERN.exec(result.stderr)
  expect(match).not.toBeNull()
  const nonce = match![1]!
  expect(match![2]).toBe(String(expectedCode))
  const receipt = readReceipt(nonce)
  expect(receipt.nonce).toBe(nonce)
  // The receipt names THIS launch's terminal handle — the watcher's second binding fact.
  expect(receipt.terminalHandle).toBe(handle)
  expect(typeof receipt.endedAt).toBe('number')
  expect(receipt.endedAt as number).toBeGreaterThanOrEqual(startedAt)
  expect(receipt.childPid).not.toBeNull()
}

describe('production doubao adapter — real-process fast-exit evidence (offline)', () => {
  it('an instantly-exiting-0 CLI surfaces exit 0 with a complete marker and a matching receipt', async () => {
    const dir = newCaseDir('exit0')
    const cli = join(dir, 'instant-exit0.mjs')
    writeFileSync(cli, 'process.exit(0)\n')
    await expectFastExit(`node "${cli}"`, 0, 'term_fastexit_0')
  })

  it('an instantly-exiting-nonzero CLI surfaces the real nonzero code with matching evidence', async () => {
    const dir = newCaseDir('exit3')
    const cli = join(dir, 'instant-exit3.mjs')
    writeFileSync(cli, 'process.exit(3)\n')
    await expectFastExit(`node "${cli}"`, 3, 'term_fastexit_3')
  })

  it('a missing command surfaces the real shell-failure status with a receipt (real shell mediation)', async () => {
    // With shell:true the shell itself spawns successfully; a nonexistent command makes the
    // SHELL exit 1 (Windows cmd), so the adapter's true observation is that exit — the marker
    // and receipt must carry it. (The adapter's own spawn 'error' path, exit 127, is exercised
    // by drift-guard cases and shows when the shell itself cannot start.)
    const result = await runAdapter({
      ORCA_DOUBAO_PREFILL: 'missing command probe',
      ORCA_DOUBAO_CLI: 'definitely-not-a-real-doubao-command-xyz',
      ORCA_TERMINAL_HANDLE: 'term_fastexit_missing'
    })
    expect(result.code).toBe(1)
    const match = NONCE_PATTERN.exec(result.stderr)
    expect(match).not.toBeNull()
    const receipt = readReceipt(match![1]!)
    expect(receipt.terminalHandle).toBe('term_fastexit_missing')
    expect(receipt.detail).toBe(`exited (code ${result.code})`)
  })

  it('captures a final unterminated session JSON line before the stderr stream closes', async () => {
    const dir = newCaseDir('unterminated-session-event')
    const cli = join(dir, 'unterminated-session-event.mjs')
    const handle = 'term_fastexit_unterminated_session'
    const eventLine = '{"type":"session","session_id":"fixture-session-final"}'
    const stderrBytes = Buffer.from(`fixture diagnostic\r\n${eventLine}`, 'utf8')
    writeFileSync(
      cli,
      `import { writeSync } from 'node:fs'\nwriteSync(2, Buffer.from(${JSON.stringify(stderrBytes.toString('base64'))}, 'base64'))\nprocess.exit(0)\n`
    )
    const preload = bufferStderrUntilExit(dir)
    const startedAt = Date.now()
    const result = await runAdapter({
      ORCA_DOUBAO_PREFILL: 'session event task',
      ORCA_DOUBAO_CLI: `node "${cli}"`,
      ORCA_TERMINAL_HANDLE: handle,
      ORCA_PANE_KEY: 'tab_fixture:session',
      ORCA_ORCHESTRATION_DISPATCH_ID: 'ctx_fixture_session_launch'
    }, 20_000, preload)
    expect(result.code).toBe(0)
    expect(result.stderrBytes.subarray(0, stderrBytes.length)).toEqual(stderrBytes)

    const receiptPath = join(
      tmpdir(),
      'orca-doubao-adapter-session',
      `${Buffer.from(handle).toString('base64url')}.json`
    )
    const index = JSON.parse(readFileSync(receiptPath, 'utf8')) as { nonce: string }
    expect(index.nonce).toMatch(/^[0-9a-f]{16}$/)
    const receipt = JSON.parse(readFileSync(join(tmpdir(), 'orca-doubao-adapter-session', `${index.nonce}.json`), 'utf8'))
    expect(receipt.nonce).toBe(index.nonce)
    expect(NONCE_PATTERN.exec(result.stderr)?.[1]).toBe(index.nonce)
    expect(receipt).toMatchObject({
      terminalHandle: handle,
      paneKey: 'tab_fixture:session',
      dispatchId: 'ctx_fixture_session_launch',
      sessionId: 'fixture-session-final'
    })
    expect(typeof receipt.startedAt).toBe('number')
    expect(receipt.startedAt as number).toBeGreaterThanOrEqual(startedAt)
    expect(typeof receipt.capturedAt).toBe('number')
    expect(receipt.capturedAt as number).toBeGreaterThanOrEqual(receipt.startedAt as number)
  })

  it.each(['\r', '\n'])('rejects a resume id containing %j before spawning the CLI', async (lineBreak) => {
    const dir = newCaseDir('invalid-resume')
    const cli = join(dir, 'must-not-launch.mjs')
    writeFileSync(cli, "process.stdout.write('FICTIONAL_CLI_WAS_LAUNCHED')\n")
    const result = await runAdapter({
      ORCA_DOUBAO_PREFILL: 'invalid resume fixture task',
      ORCA_DOUBAO_CLI: `node "${cli}"`,
      ORCA_DOUBAO_RESUME_SESSION_ID: `fixture${lineBreak}session`
    })
    expect(result.code).toBe(2)
    expect(result.stdout).toBe('')
    expect(result.stderr).toContain('resume session id contains a line break; refusing to launch')
  })

  it('passes an opaque resume id containing Windows shell metacharacters as one argv value', async () => {
    const dir = newCaseDir('resume-shell-argument')
    const cli = join(dir, 'resume-shell-argument.mjs')
    const sessionId = 'fixture-%DOUBAO_FICTIONAL_EXPANSION%&caret^-"quoted"'
    writeFileSync(cli, 'process.stdout.write(JSON.stringify(process.argv.slice(2)))\n')
    const result = await runAdapter({
      DOUBAO_FICTIONAL_EXPANSION: 'fictional-expanded-value',
      ORCA_DOUBAO_PREFILL: 'resume argument task',
      ORCA_DOUBAO_CLI: `node "${cli}"`,
      ORCA_DOUBAO_RESUME_SESSION_ID: sessionId
    })
    expect(result.code).toBe(0)
    expect(JSON.parse(result.stdout)).toEqual(['--resume', sessionId, '-p', '-'])
  })

  it('preserves buffered stderr tail bytes read after nonzero child exit before stream close', async () => {
    const dir = newCaseDir('stderr-tail-after-exit')
    const cli = join(dir, 'stderr-tail-after-exit.mjs')
    const stderrBytes = Buffer.concat([
      Buffer.from('{"type":"session","session_id":"fixture-session-tail"}\r\n'),
      Buffer.from([0xff, 0x00, 0xe4, 0xb8, 0xad]),
      Buffer.from('fixture final diagnostic without newline')
    ])
    writeFileSync(
      cli,
      `import { writeSync } from 'node:fs'\nwriteSync(2, Buffer.from(${JSON.stringify(stderrBytes.toString('base64'))}, 'base64'))\nprocess.exit(3)\n`
    )
    const preload = bufferStderrUntilExit(dir)
    const result = await runAdapter({
      ORCA_DOUBAO_PREFILL: 'stderr tail task',
      ORCA_DOUBAO_CLI: `node "${cli}"`,
      ORCA_TERMINAL_HANDLE: 'term_fastexit_stderr_tail',
      ORCA_PANE_KEY: 'tab_fixture:stderr-tail'
    }, 20_000, preload)
    expect(result.code).toBe(3)
    expect(result.stderrBytes.subarray(0, stderrBytes.length)).toEqual(stderrBytes)
  })

  it('captures a fast real-shaped session event while teeing stderr unchanged', async () => {
    const dir = newCaseDir('session-event')
    const cli = join(dir, 'session-event.mjs')
    const handle = 'term_fastexit_session'
    const eventLine = '{"type":"session","session_id":"fixture-session-123"}'
    const diagnosticBytes = Buffer.from(`fixture diagnostic\n${eventLine}\n`)
    writeFileSync(
      cli,
      `import { writeSync } from 'node:fs'\nwriteSync(2, Buffer.from(${JSON.stringify(diagnosticBytes.toString('base64'))}, 'base64'))\nprocess.exit(0)\n`
    )
    const startedAt = Date.now()
    const result = await runAdapter({
      ORCA_DOUBAO_PREFILL: 'session event task',
      ORCA_DOUBAO_CLI: `node "${cli}"`,
      ORCA_TERMINAL_HANDLE: handle,
      ORCA_PANE_KEY: 'tab_fixture:session',
      ORCA_ORCHESTRATION_DISPATCH_ID: 'ctx_fixture_session_launch'
    })
    expect(result.code).toBe(0)
    expect(result.stderrBytes.subarray(0, diagnosticBytes.length)).toEqual(diagnosticBytes)

    const receiptPath = join(
      tmpdir(),
      'orca-doubao-adapter-session',
      `${Buffer.from(handle).toString('base64url')}.json`
    )
    const index = JSON.parse(readFileSync(receiptPath, 'utf8')) as { nonce: string }
    expect(index.nonce).toMatch(/^[0-9a-f]{16}$/)
    const receipt = JSON.parse(readFileSync(join(tmpdir(), 'orca-doubao-adapter-session', `${index.nonce}.json`), 'utf8'))
    expect(receipt.nonce).toBe(index.nonce)
    expect(NONCE_PATTERN.exec(result.stderr)?.[1]).toBe(index.nonce)
    expect(receipt).toMatchObject({
      terminalHandle: handle,
      paneKey: 'tab_fixture:session',
      dispatchId: 'ctx_fixture_session_launch',
      sessionId: 'fixture-session-123'
    })
    expect(typeof receipt.startedAt).toBe('number')
    expect(receipt.startedAt as number).toBeGreaterThanOrEqual(startedAt)
    expect(typeof receipt.capturedAt).toBe('number')
    expect(receipt.capturedAt as number).toBeGreaterThanOrEqual(receipt.startedAt as number)
  })

  it('the former race window holds under stress: 15 instant exit-0 launches all report truly', async () => {
    const dir = newCaseDir('stress')
    const cli = join(dir, 'instant-exit0.mjs')
    writeFileSync(cli, 'process.exit(0)\n')
    const seenNonces = new Set<string>()
    for (let i = 0; i < 15; i += 1) {
      const startedAt = Date.now()
      const result = await runAdapter({
        ORCA_DOUBAO_PREFILL: `stress probe ${i}`,
        ORCA_DOUBAO_CLI: `node "${cli}"`,
        ORCA_TERMINAL_HANDLE: `term_fastexit_stress_${i}`
      })
      expect(result.code).toBe(0)
      const match = NONCE_PATTERN.exec(result.stderr)
      expect(match).not.toBeNull()
      const nonce = match![1]!
      seenNonces.add(nonce)
      const receipt = readReceipt(nonce)
      expect(receipt.terminalHandle).toBe(`term_fastexit_stress_${i}`)
      expect(receipt.endedAt as number).toBeGreaterThanOrEqual(startedAt)
    }
    // Each launch binds its own nonce — no cross-launch reuse.
    expect(seenNonces.size).toBe(15)
  })

  it('two launches of the SAME spec produce different nonces and separate receipts (per-launch binding)', async () => {
    const dir = newCaseDir('twolaunch')
    const cli = join(dir, 'instant-exit0.mjs')
    writeFileSync(cli, 'process.exit(0)\n')
    const env = { ORCA_DOUBAO_PREFILL: 'identical spec', ORCA_DOUBAO_CLI: `node "${cli}"` }
    const first = await runAdapter({ ...env, ORCA_TERMINAL_HANDLE: 'term_same_spec_a' })
    const second = await runAdapter({ ...env, ORCA_TERMINAL_HANDLE: 'term_same_spec_b' })
    const n1 = NONCE_PATTERN.exec(first.stderr)![1]!
    const n2 = NONCE_PATTERN.exec(second.stderr)![1]!
    expect(n1).not.toBe(n2)
    expect(readReceipt(n1).terminalHandle).toBe('term_same_spec_a')
    expect(readReceipt(n2).terminalHandle).toBe('term_same_spec_b')
  })

  it('the adapter file has no await between spawn and its last listener attachment (static ordering guard)', () => {
    const source = readFileSync(adapterPath, 'utf8')
    const fromSpawn = source.slice(source.indexOf('const child = spawn('))
    const lastListener = fromSpawn.indexOf("child.on('close'")
    expect(lastListener).toBeGreaterThan(0)
    const window = fromSpawn.slice(0, lastListener)
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n')
    expect(window).not.toContain('await ')
  })
})
