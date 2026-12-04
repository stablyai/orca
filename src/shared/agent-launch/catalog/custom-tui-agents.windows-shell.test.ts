import { spawn } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
import { resolveAgentStartupPlanInputs } from '../startup/agent-startup-plan-inputs'
import { buildAgentStartupPlan } from '../startup/tui-agent-startup'
import { stageStartupCommand } from '../../shell/launch/startup-command-staging'
import { platform } from 'node:process'

// REAL-WINDOWS-SHELL acceptance for custom TUI agents (stablyai/orca#47662), round 3.
//
// File-boundary rules (round 3 — enforced, not just documented):
//   - EVERY actually-running case creates its OWN unique directory with spaces
//     in its name under tmp-evidence/ inside this workspace. No paths are
//     shared between cases; no fixture or output is reused.
//   - The shared tmp-evidence root is created recursively (this only creates,
//     never replaces); each case directory itself is created with a bare
//     mkdirSync so an existing name fails loudly — atomic uniqueness, never
//     an overwrite. Every fixture/output file is written with flag 'wx'
//     (exclusive create: the write fails if the file already exists).
//   - Nothing is ever deleted, unlinked, or cleaned. Evidence from earlier
//     rounds is preserved untouched.
//   - Skips happen BEFORE any filesystem access: on non-Windows the whole
//     describe is skipped at module scope; if the spaced-executable
//     precondition is unmet, the reason is console.logged BEFORE skip() and
//     no directory or fixture is created.
//   - Each case writes its own case-record.json (also 'wx') containing the
//     exact command, exit code, full stdout/stderr, the expected prompt, and
//     the received argv (or null) — success fragments are not selectively
//     logged.
//
// Method (round 4 update):
//   - GAP-A (quoted PowerShell head parse failure) is FIXED at the production
//     delivery layer: stageStartupCommand now prefixes the call operator for
//     win32 PowerShell quoted heads (see its regression suite,
//     startup-command-staging.powershell-call-operator.test.ts, which drives
//     the full plan → staging → real PowerShell pipeline).
//   - The two former "EXPECTED-FAILURE reproduction locks" are kept as raw-line
//     PARSE-SEMANTICS records: PowerShell still rejects a bare line opening
//     with a quoted string — that is exactly why the delivery layer prefixes —
//     and each record additionally asserts the production staging now delivers
//     the same plan line with the mechanical `& ` prefix.
//   - The control cases keep their hand-added mechanical `& ` prefix solely to
//     isolate GAP-B (prompt fidelity) from GAP-A; their received-argv records
//     remain the unfixed GAP-B measurements (embedded double quotes dropped by
//     PS 5.1 native handoff; .cmd heads truncate multiline prompts at CRLF).
//   - Tests named "PowerShell parse-semantics record" are green while
//     PowerShell parses raw quoted-string heads as expression errors; if such
//     a record FAILS, PowerShell itself changed and both this file and the
//     validation doc must be re-measured.
//
// PowerShell is invoked as a local process with -NoProfile -NonInteractive
// against a local no-model argv fixture; no execution policy, profile, or
// permission settings are touched.

const d = platform === 'win32' ? describe : describe.skip

const WORKSPACE_TMP = join(process.cwd(), 'tmp-evidence')
const NODE = process.execPath
const NODE_IS_SPACED = NODE.includes(' ')
const SKIP_REASON = `SKIP BEFORE ANY FILESYSTEM ACCESS: process.execPath (${NODE}) has no spaces on this machine, so the quoted-space-path head cannot be exercised here`

// Prompt exercises every fidelity risk: CRLF, double quotes, a literal backtick,
// $, single quotes, spaces. Compared VERBATIM against what the fixture receives.
const PROMPT = ['deploy "tier two" for \'sam\'', 'check `backtick` and $dollar path'].join('\r\n')

function createCaseDir(label: string): string {
  mkdirSync(WORKSPACE_TMP, { recursive: true })
  const dir = join(WORKSPACE_TMP, `orca shell probe ${process.pid}-${Date.now()}-${label}`)
  // No recursive: if this name already exists, throw — never overwrite.
  mkdirSync(dir)
  return dir
}

function writeExclusive(path: string, content: string): void {
  writeFileSync(path, content, { flag: 'wx' })
}

function buildWinLaunchPlan(launchCommand: string, prompt: string) {
  return buildAgentStartupPlan({
    ...resolveAgentStartupPlanInputs({
      agent: 'claude',
      settings: { agentCmdOverrides: { claude: launchCommand } },
      launchCommand,
      platform: 'win32',
      shell: undefined,
      isRemote: false
    }),
    prompt,
    allowEmptyPromptLaunch: true
  })
}

type ShellResult = { code: number | null; stderr: string; stdout: string }

async function runInPowerShell(commandLine: string, cwd: string, timeoutMs = 60_000): Promise<ShellResult> {
  return new Promise((resolve, reject) => {
    const child = spawn('powershell.exe', ['-NoProfile', '-NonInteractive'], {
      cwd,
      stdio: ['pipe', 'pipe', 'pipe'],
      windowsHide: true
    })
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
    })
    child.stderr?.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    const timer = setTimeout(() => {
      child.kill()
      reject(new Error(`powershell timed out. stderr so far:\n${stderr}`))
    }, timeoutMs)
    child.on('error', (error) => {
      clearTimeout(timer)
      reject(error)
    })
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve({ code, stderr, stdout })
    })
    child.stdin?.write(`${commandLine}\r\nexit\r\n`)
    child.stdin?.end()
  })
}

type Received = { cwd: string; argv: string[] } | null

function readReceived(path: string): Received {
  try {
    return JSON.parse(readFileSync(path, 'utf8'))
  } catch {
    return null
  }
}

interface CaseRecord {
  case: string
  dir: string
  command: string
  exitCode: number | null
  stdout: string
  stderr: string
  expectedPrompt: string
  received: Received
}

function writeCaseRecord(dir: string, record: CaseRecord): void {
  writeExclusive(join(dir, 'case-record.json'), JSON.stringify(record, null, 2))
}

d('real Windows shell acceptance (win32; each running case gets its own unique spaced evidence dir)', () => {
  it('PowerShell parse-semantics record (raw line, direct node head): a bare quoted head is a parser error, while production staging now delivers the same line with the call operator', async ({ skip }) => {
    if (!NODE_IS_SPACED) {
      console.log(SKIP_REASON)
      skip()
      return
    }
    const dir = createCaseDir('gapa-direct')
    const echoMjs = join(dir, 'echo argv.mjs')
    writeExclusive(
      echoMjs,
      [
        `import { writeFileSync } from 'node:fs'`,
        `const out = process.argv[2]`,
        `writeFileSync(out, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(3) }), { flag: 'wx' })`
      ].join('\n')
    )
    const outDirect = join(dir, 'out-direct.json')
    const plan = buildWinLaunchPlan(`"${NODE}" "${echoMjs}" "${outDirect}"`, PROMPT)
    expect(plan).not.toBeNull()
    console.log('[case gapa-direct] plan.launchCommand:', plan?.launchCommand)
    // The generated line starts with a double-quoted string — PowerShell's expression ambiguity.
    expect(plan?.launchCommand.startsWith(`"${NODE}"`)).toBe(true)
    expect(plan?.launchCommand).not.toMatch(/[\r\n]/)
    // Post-fix adaptation: the product no longer types this raw line — the
    // shared delivery layer prefixes the call operator for win32 PowerShell.
    const staged = stageStartupCommand({
      command: plan?.launchCommand ?? '',
      shellPath: 'powershell.exe',
      orcaBuiltLine: true,
      platform: 'win32'
    })
    expect(staged.delivery).toBe('typed')
    expect(staged.command).toBe(`& ${plan?.launchCommand ?? ''}`)
    const result = await runInPowerShell(plan?.launchCommand ?? '', dir)
    console.log('[case gapa-direct] exit:', result.code, '\nstdout:', result.stdout, '\nstderr:', result.stderr)
    writeCaseRecord(dir, {
      case: 'gapa-direct',
      dir,
      command: plan?.launchCommand ?? '',
      exitCode: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      expectedPrompt: PROMPT,
      received: readReceived(outDirect)
    })
    // Raw-line semantics (unchanged by the delivery fix): PowerShell still
    // rejects a bare line opening with a quoted string. The PRODUCT path is
    // covered by the staging assertion above and the staging regression suite.
    expect(
      result.stderr,
      'if this fails, PowerShell changed how it parses raw quoted-string heads — re-measure this record'
    ).toMatch(/Unexpected token/)
    expect(existsSync(outDirect)).toBe(false)
  })

  it('control case (GAP-B measurement): the same plan line with only a mechanical `& ` prefix runs; full expected/received recorded per case', async ({ skip }) => {
    if (!NODE_IS_SPACED) {
      console.log(SKIP_REASON)
      skip()
      return
    }
    const dir = createCaseDir('control-direct')
    const echoMjs = join(dir, 'echo argv.mjs')
    writeExclusive(
      echoMjs,
      [
        `import { writeFileSync } from 'node:fs'`,
        `const out = process.argv[2]`,
        `writeFileSync(out, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(3) }), { flag: 'wx' })`
      ].join('\n')
    )
    const outDirect = join(dir, 'out-direct.json')
    const plan = buildWinLaunchPlan(`"${NODE}" "${echoMjs}" "${outDirect}"`, PROMPT)
    expect(plan).not.toBeNull()
    // Sole transformation: mechanical call-operator prefix to isolate GAP-A.
    // The prompt token is the plan's own output, untouched.
    const command = `& ${plan?.launchCommand ?? ''}`
    const result = await runInPowerShell(command, dir)
    const received = readReceived(outDirect)
    console.log('[case control-direct] command:', command, '\nexit:', result.code, '\nstdout:', result.stdout, '\nstderr:', result.stderr)
    console.log('[expected prompt, verbatim]', JSON.stringify(PROMPT))
    console.log('[received argv, verbatim]', JSON.stringify(received))
    writeCaseRecord(dir, {
      case: 'control-direct',
      dir,
      command,
      exitCode: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      expectedPrompt: PROMPT,
      received
    })
    expect(result.stderr).not.toMatch(/Unexpected token/)
    expect(received).not.toBeNull()
    expect(received?.cwd).toBe(dir)
    // MEASURED outcome (locked, not pre-claimed): the plan's own multiline
    // escaping survives the shell parse — real CRLF, literal backtick, literal $,
    // single quotes intact — but PS 5.1's native argument handoff still drops the
    // embedded double quotes and splits the token at the freed space.
    expect(received?.argv[0]).toBe('--dangerously-skip-permissions')
    expect(received?.argv[1]).toBe('deploy tier')
    expect(received?.argv[2]).toBe("two for 'sam'\r\ncheck `backtick` and $dollar path")
    // The full prompt never arrives as one token. If this FAILS (PROMPT found
    // intact), native-quote handling reached this path — the fidelity gap is
    // FIXED; update this lock and the validation doc.
    expect(
      received?.argv.includes(PROMPT),
      'if this fails, embedded-quote fidelity is fixed on this path — update the lock'
    ).toBe(false)
  })

  it('PowerShell parse-semantics record (raw line, .cmd head): a bare quoted .cmd head is a parser error, while production staging now delivers the same line with the call operator', async ({ skip }) => {
    if (!NODE_IS_SPACED) {
      console.log(SKIP_REASON)
      skip()
      return
    }
    const dir = createCaseDir('gapa-cmd')
    const echoMjs = join(dir, 'echo argv.mjs')
    writeExclusive(
      echoMjs,
      [
        `import { writeFileSync } from 'node:fs'`,
        `const out = process.argv[2]`,
        `writeFileSync(out, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(3) }), { flag: 'wx' })`
      ].join('\n')
    )
    const echoCmd = join(dir, 'echo argv.cmd')
    const outCmd = join(dir, 'out-cmd.json')
    writeExclusive(echoCmd, `@echo off\r\n"${NODE}" "%~dp0echo argv.mjs" "${outCmd}" %*\r\n`)
    const plan = buildWinLaunchPlan(`"${echoCmd}"`, PROMPT)
    expect(plan).not.toBeNull()
    // Post-fix adaptation: same staging assertion as the direct-head record.
    const staged = stageStartupCommand({
      command: plan?.launchCommand ?? '',
      shellPath: 'powershell.exe',
      orcaBuiltLine: true,
      platform: 'win32'
    })
    expect(staged.delivery).toBe('typed')
    expect(staged.command).toBe(`& ${plan?.launchCommand ?? ''}`)
    const result = await runInPowerShell(plan?.launchCommand ?? '', dir)
    console.log('[case gapa-cmd] plan.launchCommand:', plan?.launchCommand)
    console.log('[case gapa-cmd] exit:', result.code, '\nstdout:', result.stdout, '\nstderr:', result.stderr)
    writeCaseRecord(dir, {
      case: 'gapa-cmd',
      dir,
      command: plan?.launchCommand ?? '',
      exitCode: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      expectedPrompt: PROMPT,
      received: readReceived(outCmd)
    })
    // Raw-line semantics (unchanged by the delivery fix); the product path is
    // covered by the staging assertion above.
    expect(
      result.stderr,
      'if this fails, PowerShell changed how it parses raw quoted .cmd heads — re-measure this record'
    ).toMatch(/Unexpected token/)
    expect(existsSync(outCmd)).toBe(false)
  })

  it('control case (.cmd bridge with `& ` head): runs through batch reparse; per-case record keeps full expected/received', async ({ skip }) => {
    if (!NODE_IS_SPACED) {
      console.log(SKIP_REASON)
      skip()
      return
    }
    const dir = createCaseDir('control-cmd')
    const echoMjs = join(dir, 'echo argv.mjs')
    writeExclusive(
      echoMjs,
      [
        `import { writeFileSync } from 'node:fs'`,
        `const out = process.argv[2]`,
        `writeFileSync(out, JSON.stringify({ cwd: process.cwd(), argv: process.argv.slice(3) }), { flag: 'wx' })`
      ].join('\n')
    )
    const echoCmd = join(dir, 'echo argv.cmd')
    const outCmd = join(dir, 'out-cmd.json')
    writeExclusive(echoCmd, `@echo off\r\n"${NODE}" "%~dp0echo argv.mjs" "${outCmd}" %*\r\n`)
    const plan = buildWinLaunchPlan(`"${echoCmd}"`, PROMPT)
    expect(plan).not.toBeNull()
    const command = `& ${plan?.launchCommand ?? ''}`
    const result = await runInPowerShell(command, dir)
    const received = readReceived(outCmd)
    console.log('[case control-cmd] command:', command, '\nexit:', result.code, '\nstdout:', result.stdout, '\nstderr:', result.stderr)
    console.log('[expected prompt, verbatim]', JSON.stringify(PROMPT))
    console.log('[received .cmd argv, verbatim]', JSON.stringify(received))
    writeCaseRecord(dir, {
      case: 'control-cmd',
      dir,
      command,
      exitCode: result.code,
      stdout: result.stdout,
      stderr: result.stderr,
      expectedPrompt: PROMPT,
      received
    })
    expect(result.stderr).not.toMatch(/Unexpected token/)
    expect(received).not.toBeNull()
    expect(received?.cwd).toBe(dir)
    // MEASURED (locked): cmd.exe ends the quoted argument at the embedded CRLF,
    // so only the prompt's first line fragment reaches the agent; the rest is
    // truncated (and the remainder is re-parsed by the shell as new commands).
    expect(received?.argv[0]).toBe('--dangerously-skip-permissions')
    expect(received?.argv[1]).toBe('deploy tier')
    expect(received?.argv[2]).toBe("two for 'sam'")
    expect(received?.argv.some((token) => token.includes('check `backtick`'))).toBe(false)
  })
})
