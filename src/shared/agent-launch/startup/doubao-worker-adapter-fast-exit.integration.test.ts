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
// the former race window.
import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it } from 'vitest'

const adapterPath = fileURLToPath(new URL('./doubao-worker-adapter.mjs', import.meta.url))
const caseRoots: string[] = []

function newCaseDir(name: string): string {
  const dir = mkdtempSync(join(tmpdir(), `orca-adapter-fastexit-${name}-`))
  caseRoots.push(dir)
  return dir
}
afterEach(() => {
  for (const dir of caseRoots.splice(0)) rmSync(dir, { recursive: true, force: true })
})

interface RunResult {
  code: number
  stderr: string
  stdout: string
}

function runAdapter(env: Record<string, string>, timeoutMs = 20_000): Promise<RunResult> {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [adapterPath], {
      env: { ...process.env, ...env },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true
    })
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`adapter did not exit within ${timeoutMs}ms`))
    }, timeoutMs)
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', reject)
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? -1, stderr, stdout })
    })
  })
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
    const lastListener = fromSpawn.indexOf("child.on('exit'")
    expect(lastListener).toBeGreaterThan(0)
    const window = fromSpawn.slice(0, lastListener)
      .split('\n')
      .filter((line) => !line.trim().startsWith('//'))
      .join('\n')
    expect(window).not.toContain('await ')
  })
})
