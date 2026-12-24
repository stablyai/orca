#!/usr/bin/env node
// Orca production Doubao worker adapter.
//
// Static protocol source: the Doubao CLI's own shipped help, installed with the CLI at
// %LOCALAPPDATA%\doubao_cli\app\current\resources\js_app\cli-help.txt (v2.38.4):
//   "doubao -p -  将管道输入作为完整提示词，输出后退出"  (-p - uses piped stdin as the complete
//   prompt, prints output, exits) and "-p - 要求非空管道输入" (requires non-empty pipe input).
// Pipe input is UTF-8, capped at 1 MiB by the CLI.
//
// Orca's env-carrier launch plan sets, in the spawn environment only:
//   ORCA_DOUBAO_PREFILL  the task prompt, verbatim (leading/trailing whitespace and CRLF preserved)
//   ORCA_DOUBAO_CLI      the user's configured Doubao command (shell string, own semantics)
//   ORCA_DOUBAO_SHELL    the shell that command was written for (powershell/cmd/posix); the
//                        adapter spawns the command with the same shell and quoting contract
// The adapter launches `<cli> -p -` (or its documented resume/continue form), pipes the prompt
// to stdin unchanged, and tees stdout/stderr unchanged while capturing session JSON from stderr.
// No prompt bytes ever touch the shell command line.
// Fail-closed: missing inputs or a failed spawn exit nonzero with an explicit message; nothing is
// invented (no session ids, no permission flags, no fake status).
//
// The loader's update prompt cannot consume stdin here: update.cjs notifier() returns null unless
// stdin/stdout/stderr are all TTYs (the adapter pipes stdin), and DOUBAO_CLI_NO_UPDATE_CHECK=1 is
// the loader's own documented opt-out, set defensively.
//
// Test-observability hook (harness-only): when DOUBAO_FIXTURE_DIR is present (set by the test
// environment; never set by Orca's launch plan), the adapter records its own pid and its direct
// child's pid to <dir>/adapter-pid.json BEFORE spawning. DOUBAO_TEST_RUN_TOKEN (same harness-only
// contract) stamps the receipt with the current test run's identity, so the lifecycle harness can
// detect a reused recordDir carrying a stale receipt from another run and refuse to name or kill
// those pids. Without the env vars nothing is written, so real Doubao launches are untouched.
//
// Event-subscription ordering contract: every statement between spawn() and the last child
// listener attachment is SYNCHRONOUS (no await, no promise scheduling). A CLI that dies
// instantly — missing executable, immediate nonzero exit — therefore cannot deliver its
// 'error'/'exit' events into an empty listener gap: child_process emits those events on the
// future event loop, and by the time any turn runs, all listeners below are already attached.

import { execFile, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { writeFileSync, mkdirSync, renameSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const PROMPT_ENV_VAR = 'ORCA_DOUBAO_PREFILL'
const CLI_ENV_VAR = 'ORCA_DOUBAO_CLI'
const CLI_SHELL_ENV_VAR = 'ORCA_DOUBAO_SHELL'
const RESUME_SESSION_ENV_VAR = 'ORCA_DOUBAO_RESUME_SESSION_ID'
const SESSION_RECEIPT_DIR = 'orca-doubao-adapter-session'
const SESSION_EVENT_MAX_BYTES = 16 * 1024

// Structured completion (production contract): when the launch plan sets the orchestration
// report identity (see worker-placement-topology.ts / runtime-agent-terminal-startup.ts), a CLI
// that exits 0 hands its real reply (a bounded tail of the CLI's own stdout, piped via
// `--body-file -`) to the SAME worker_done mail lane an interactive worker uses:
//   `<ORCA_ORCHESTRATION_CLI> orchestration send --from <ORCA_TERMINAL_HANDLE> --type worker_done
//      --task-id <id> --dispatch-id <id> --outcome succeeded --subject "doubao worker task completed"
//      --body-file -` (reply tail on stdin)
// The runtime's production receive path (finished-worker-mail + task settlement) then settles the
// Dispatch — identity-bound (ORCA_TERMINAL_HANDLE / ORCA_PANE_KEY), stale-refused, with a
// worker_report fact. Missing env, a nonzero CLI exit, a signal death, or a failed/timed-out send
// all mean NO report: the Dispatch stays honestly finished_unverified. The adapter never invents
// an outcome, and report failure never changes the real exit code.
const REPORT_ENABLED_ENV_VAR = 'ORCA_ORCHESTRATION_REPORT'
const REPORT_TASK_ENV_VAR = 'ORCA_ORCHESTRATION_TASK_ID'
const REPORT_DISPATCH_ENV_VAR = 'ORCA_ORCHESTRATION_DISPATCH_ID'
const REPORT_CLI_ENV_VAR = 'ORCA_ORCHESTRATION_CLI'
const REPORT_SUBJECT = 'doubao worker task completed'
const REPORT_BODY_MAX_CHARS = 8000
const REPORT_SEND_TIMEOUT_MS = 12_000
const REPORT_TREE_CLEANUP_MS = 3_000

const reportConfig = (() => {
  if (process.env[REPORT_ENABLED_ENV_VAR] !== '1') return null
  const taskId = process.env[REPORT_TASK_ENV_VAR]
  const dispatchId = process.env[REPORT_DISPATCH_ENV_VAR]
  const cli = process.env[REPORT_CLI_ENV_VAR]
  if (!taskId || !dispatchId || !cli) return null
  const terminalHandle = process.env.ORCA_TERMINAL_HANDLE
  if (!terminalHandle) return null
  return { taskId, dispatchId, cli, terminalHandle }
})()

const prompt = process.env[PROMPT_ENV_VAR]
if (prompt === undefined || prompt === '') {
  process.stderr.write(`orca-doubao-adapter: ${PROMPT_ENV_VAR} is missing or empty; refusing to launch.\n`)
  process.exit(2)
}
const cliCommand = process.env[CLI_ENV_VAR]
if (cliCommand === undefined || cliCommand === '') {
  process.stderr.write(`orca-doubao-adapter: ${CLI_ENV_VAR} is missing or empty; refusing to launch.\n`)
  process.exit(2)
}
const resumeSessionId = process.env[RESUME_SESSION_ENV_VAR]
if (resumeSessionId && /[\r\n]/.test(resumeSessionId)) {
  process.stderr.write('orca-doubao-adapter: resume session id contains a line break; refusing to launch.\n')
  process.exit(2)
}
// The launch plan builds the configured command for the shell that typed the launch line
// (PowerShell by default on Windows, cmd when the user chose it, a POSIX shell elsewhere).
// The adapter spawns that command as a child, so it must re-use the same shell: running a
// PowerShell-quoted string through cmd.exe leaves single quotes literal and drops arguments.
// Older plans do not set the var; Windows plans have always defaulted to PowerShell.
const cliShell = process.env[CLI_SHELL_ENV_VAR] ?? (process.platform === 'win32' ? 'powershell' : 'posix')
if (cliShell !== 'powershell' && cliShell !== 'cmd' && cliShell !== 'posix') {
  process.stderr.write(`orca-doubao-adapter: ${CLI_SHELL_ENV_VAR} must be powershell, cmd, or posix; refusing to launch.\n`)
  process.exit(2)
}
function quoteShellArgument(value) {
  if (cliShell === 'powershell') {
    // A single-quoted PowerShell literal: the only escape is a doubled apostrophe.
    return "'" + value.replaceAll("'", "''") + "'"
  }
  if (cliShell === 'posix') {
    return "'" + value.replaceAll("'", "'\\''") + "'"
  }
  // Quote for cmd.exe and the child argv parser; JSON.stringify is not shell-safe here.
  let quoted = '"'
  let backslashes = 0
  for (const char of value) {
    if (char === '\\') {
      backslashes += 1
      continue
    }
    if (char === '"') {
      quoted += `${'\\'.repeat(backslashes * 2)}""`
      backslashes = 0
      continue
    }
    if (char === '%') {
      quoted += `${'\\'.repeat(backslashes * 2)}"^%"`
      backslashes = 0
      continue
    }
    quoted += `${'\\'.repeat(backslashes)}${char}`
    backslashes = 0
  }
  return `${quoted}${'\\'.repeat(backslashes * 2)}"`
}
const cliPromptArgs = resumeSessionId
  ? `--resume ${quoteShellArgument(resumeSessionId)} -p -`
  : '-p -'

// Harness-only (see receipt comment): bounded creation-time capture for the adapter and its
// shell via CIM. Windows-only path, test hook only; nulls on any failure (fail-closed: the
// harness will refuse to kill pids without fingerprints rather than guess).
const runExecFile = promisify(execFile)
async function captureFingerprints(pids) {
  const out = {}
  for (const pid of pids) {
    out[String(pid)] = null
  }
  try {
    const filter = pids.map((pid) => `ProcessId=${pid}`).join(' or ')
    const { stdout } = await runExecFile(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command',
        `$ErrorActionPreference='Stop'; Get-CimInstance -ClassName Win32_Process -Filter "${filter}" | ForEach-Object { Write-Output ("FT=" + $_.ProcessId + "," + $_.CreationDate.ToFileTime()) }`],
      { timeout: 10_000, windowsHide: true }
    )
    for (const line of stdout.split('\n').map((line) => line.trim())) {
      const match = /^FT=(\d+),(\d+)$/.exec(line)
      if (match !== null) {
        // FILETIME is 100 ns ticks; convert to milliseconds before subtracting the Unix epoch
        // offset (which is already in milliseconds). Subtracting first scales the offset wrong.
        out[match[1]] = Number(match[2]) / 10_000 - 11_644_473_600_000
      }
    }
  } catch {
    // Fingerprints stay null — the harness will treat those pids as having no kill authority.
  }
  return out
}

// Harness-only pid receipt (see header). Written before spawn; a failure to write is logged to
// stderr and ignored — the adapter's contract is the launch, never the receipt.
let harnessReceiptPath = null
if (process.env.DOUBAO_FIXTURE_DIR) {
  try {
    harnessReceiptPath = join(process.env.DOUBAO_FIXTURE_DIR, 'adapter-pid.json')
    writeFileSync(harnessReceiptPath, JSON.stringify({ adapterPid: process.pid, runToken: process.env.DOUBAO_TEST_RUN_TOKEN ?? null }))
  } catch (error) {
    harnessReceiptPath = null
    process.stderr.write(`orca-doubao-adapter: could not write adapter-pid receipt: ${String(error)}\n`)
  }
}

// The configured command keeps the user's own shell semantics; only the task text is kept out of
// this string. The session id is shell-quoted as one argument for the SAME shell the command was
// written for, so `--resume` reaches the CLI instead of being mangled by a different parser.
const cliCommandLine = `${cliCommand} ${cliPromptArgs}`
const cliSpawnOptions = {
  stdio: ['pipe', 'pipe', 'pipe'],
  windowsHide: true,
  env: { ...process.env, DOUBAO_CLI_NO_UPDATE_CHECK: '1' }
}
const child = (() => {
  if (cliShell === 'powershell') {
    // A quoted executable head is a string expression in PowerShell, not an invocation; the call
    // operator makes it run. -EncodedCommand carries the script without a second quoting pass
    // through cmd.exe, which is where the single quotes used to be lost. -Command alone does not
    // propagate a native CLI's exit code, so exit with the CLI's own $LASTEXITCODE.
    const head = /^\s*["']/.test(cliCommand) ? `& ${cliCommandLine}` : cliCommandLine
    // A command that never starts (a bad path, a missing exe) leaves $LASTEXITCODE unset, and
    // `exit $null` is 0 — which would let a launch that never ran report worker_done succeeded.
    // Stop on the first error and treat an unset code as failure.
    const script = `$ErrorActionPreference = 'Stop'; ${head}; if ($null -eq $LASTEXITCODE) { exit 1 }; exit $LASTEXITCODE`
    const encoded = Buffer.from(script, 'utf16le').toString('base64')
    return spawn('powershell.exe', ['-NoProfile', '-NonInteractive', '-EncodedCommand', encoded], cliSpawnOptions)
  }
  return spawn(cliCommandLine, { ...cliSpawnOptions, shell: true })
})()

// Bounded stdout tail for the completion report (empty unless reportConfig exists). The tee is
// attached synchronously with the other child listeners (event-ordering contract above); a child
// that dies instantly therefore still cannot escape the subscription window.
const stderrLineChunks = []
let stderrLineBytes = 0
let stderrLineOverflow = false
let capturedSessionId = null
const SESSION_LINE_MAX_BYTES = SESSION_EVENT_MAX_BYTES
const sessionTerminalHandle = process.env.ORCA_TERMINAL_HANDLE ?? null
const sessionPaneKey = process.env.ORCA_PANE_KEY ?? null
const sessionStartedAt = Date.now()
const flushStderrLine = () => {
  if (stderrLineOverflow) {
    stderrLineChunks.length = 0
    stderrLineBytes = 0
    stderrLineOverflow = false
    return
  }
  if (stderrLineChunks.length === 0) return
  const line = Buffer.concat(stderrLineChunks).toString('utf8').replace(/\r$/, '')
  stderrLineChunks.length = 0
  stderrLineBytes = 0
  let event
  try {
    event = JSON.parse(line)
  } catch {
    return
  }
  if (
    capturedSessionId === null &&
    event?.type === 'session' &&
    typeof event.session_id === 'string' &&
    event.session_id.length > 0 &&
    Buffer.byteLength(event.session_id, 'utf8') <= SESSION_EVENT_MAX_BYTES
  ) {
    capturedSessionId = event.session_id
    writeSessionReceipt()
  }
}
const captureStderrChunk = (chunk) => {
  // Tee original Buffer bytes, not a decoded/re-encoded string. Parsing is a side channel only.
  process.stderr.write(chunk)
  for (let offset = 0; offset < chunk.length; offset += 1) {
    const byte = chunk[offset]
    if (byte === 0x0a) {
      flushStderrLine()
      continue
    }
    if (!stderrLineOverflow) {
      stderrLineBytes += 1
      if (stderrLineBytes <= SESSION_LINE_MAX_BYTES) {
        stderrLineChunks.push(chunk.subarray(offset, offset + 1))
      } else {
        stderrLineOverflow = true
        stderrLineChunks.length = 0
      }
    }
  }
}
let sessionReceiptWritten = false
let sessionIndexPublished = false
const writeSessionReceipt = () => {
  if (!capturedSessionId || !sessionTerminalHandle || !sessionPaneKey || sessionIndexPublished) return
  try {
    const dir = join(tmpdir(), SESSION_RECEIPT_DIR)
    mkdirSync(dir, { recursive: true, mode: 0o700 })
    // The per-launch nonce is private adapter state, never passed to the child. Create the
    // immutable receipt exclusively; a predictable handle file is only a discovery index.
    if (!sessionReceiptWritten) {
      writeFileSync(
        join(dir, `${EXIT_NONCE}.json`),
        JSON.stringify({
          nonce: EXIT_NONCE,
          terminalHandle: sessionTerminalHandle,
          paneKey: sessionPaneKey,
          dispatchId: process.env.ORCA_ORCHESTRATION_DISPATCH_ID ?? null,
          sessionId: capturedSessionId,
          startedAt: sessionStartedAt,
          capturedAt: Date.now()
        }),
        { flag: 'wx' }
      )
      sessionReceiptWritten = true
    }
    const destination = join(dir, `${Buffer.from(sessionTerminalHandle).toString('base64url')}.json`)
    const temporary = `${destination}.${randomBytes(8).toString('hex')}.tmp`
    writeFileSync(temporary, JSON.stringify({ nonce: EXIT_NONCE }), { flag: 'wx' })
    renameSync(temporary, destination)
    sessionIndexPublished = true
  } catch (error) {
    process.stderr.write(`orca-doubao-adapter: could not write session receipt: ${String(error)}\n`)
  }
}
const replyTail = []
let replyTailBytes = 0
const REPLY_TAIL_MAX_BYTES = 16 * 1024
if (reportConfig !== null) {
  child.stdout.on('data', (chunk) => {
    process.stdout.write(chunk)
    replyTail.push(chunk)
    replyTailBytes += chunk.length
    // Trim only the excess bytes, keeping the newest tail intact — dropping a whole chunk would
    // discard a large final reply and make a successful CLI exit look reply-less (no worker_done).
    while (replyTailBytes > REPLY_TAIL_MAX_BYTES && replyTail.length > 0) {
      const excess = replyTailBytes - REPLY_TAIL_MAX_BYTES
      const oldest = replyTail[0]
      if (excess >= oldest.length) {
        replyTailBytes -= oldest.length
        replyTail.shift()
      } else {
        replyTail[0] = oldest.subarray(excess)
        replyTailBytes -= excess
      }
    }
  })
} else {
  child.stdout.on('data', (chunk) => {
    process.stdout.write(chunk)
  })
}

// Parse and tee stderr before attaching any later asynchronous work; line parsing handles chunks
// split at arbitrary byte boundaries, while the tee preserves the stream unchanged.
child.stderr.on('data', captureStderrChunk)
child.stderr.on('end', flushStderrLine)

// Everything from here to the end of the close-handler attachment is synchronous by contract
// (see the header): no await may appear between spawn() and these listener registrations.

// Completion markers (product behavior, always — never fixture-gated): the adapter reports its
// own real observation of the CLI's end on stderr so a persistent pane host (the launch shell
// outlives the one-shot) carries durable end evidence. Two facts bind each line to THIS launch:
// (1) the nonce is a fresh 16-hex value per launch (crypto.randomBytes), so a previous round's
// marker on a reused pane differs from this one, and (2) the adapter writes a receipt file
// <osTmp>/orca-doubao-adapter-exit/<nonce>.json naming this terminal handle and the receipt
// time — only this adapter process knows the nonce (it is never put in the child's env), so
// only it can produce that file. Orca's watcher accepts the marker ONLY when the receipt
// exists and matches (see doubao-worker-adapter-contract.ts); the marker alone is never
// trusted as a process fact. This binds against ACCIDENTAL misreads (stale rounds, echoed
// task text, old formats) — it is not a security boundary between processes of the same user.
// The literals here ('orca-doubao-adapter[' / ']: cli exited (code ' / ']: cli terminated by
// signal ') MUST stay byte-identical to the shared constants (wait-for-carried-launch.test.ts
// guards the drift).
const EXIT_NONCE = randomBytes(8).toString('hex')
const writeExitReceipt = (detail) => {
  // Best-effort: a failed receipt write still prints the marker, but the watcher requires the
  // receipt and will hold unknown — honest degradation, never a fake exit fact.
  try {
    const dir = join(tmpdir(), 'orca-doubao-adapter-exit')
    mkdirSync(dir, { recursive: true })
    writeFileSync(
      join(dir, `${EXIT_NONCE}.json`),
      JSON.stringify({
        nonce: EXIT_NONCE,
        terminalHandle: process.env.ORCA_TERMINAL_HANDLE ?? null,
        childPid: child.pid ?? null,
        detail,
        endedAt: Date.now()
      })
    )
  } catch (error) {
    process.stderr.write(`orca-doubao-adapter: could not write exit receipt: ${String(error)}\n`)
  }
}
const writeExitMarker = (detail) => {
  writeExitReceipt(detail)
  process.stderr.write(`orca-doubao-adapter[${EXIT_NONCE}]: cli ${detail}\n`)
}

// Best-effort fingerprint upgrade state; the close handler waits for it (bounded) so the
// harness receipt keeps its instance identity, but no event can be lost meanwhile — the
// handlers below are attached synchronously, this promise is only awaited FROM the handler.
let pendingFingerprintWrite = Promise.resolve()

child.on('error', (error) => {
  process.stderr.write(`orca-doubao-adapter: failed to start ${CLI_ENV_VAR}: ${error.message}\n`)
  writeExitMarker('exited (code 127)')
  process.exit(127)
})

// The prompt must reach stdin byte-exact; once the child dies early the write may fail with EPIPE,
// which only means the task failed — the close event still lands and carries the real status.
child.stdin.on('error', () => {})
child.stdin.end(prompt, 'utf8')

// 'exit' may arrive while stdout/stderr still contain buffered bytes. Wait for 'close'
// so the report tail and final unterminated session line are captured before finalization.
child.on('close', (code, signal) => {
  const finish = (exitCode) => {
    writeSessionReceipt()
    if (signal) {
      process.stderr.write(`orca-doubao-adapter: doubao CLI terminated by signal ${signal}.\n`)
      writeExitMarker(`terminated by signal ${signal}`)
    } else {
      writeExitMarker(`exited (code ${exitCode})`)
    }
    process.exit(exitCode)
  }
  // The exit status should include the fingerprint upgrade: process.exit BEFORE the pending
  // capture completes would leave the receipt without instance identity, robbing the harness
  // of kill authority for the shell pid. Bounded: the capture has its own 10s timeout, and
  // this watchdog exits by deadline even if the promise never settles.
  const finishCode = signal ? 1 : (code ?? 1)
  let settled = false
  const finishOnce = () => {
    if (settled) return
    settled = true
    finish(finishCode)
  }
  // Structured completion: only a REAL exit 0 with the report identity configured attempts the
  // send; every other ending skips it (honest finished_unverified). Bounded by the send's own
  // 12s watchdog; the report attempt runs INSIDE the same deadline as the fingerprint upgrade.
  const reportDone =
    finishCode === 0 && reportConfig !== null ? completeWithReport() : Promise.resolve()
  void Promise.allSettled([pendingFingerprintWrite, reportDone]).then(finishOnce, finishOnce)
  setTimeout(finishOnce, 24_000).unref()
})

// Harness-only: record the direct child (the shell that mediates the user command) so the test
// harness can verify the whole created subtree. The shell pid is written IMMEDIATELY (any
// consumer reading the receipt mid-run must see it); fingerprints are a best-effort upgrade.
// fingerprints: creation time (epoch ms) of adapter + shell, captured HERE at launch — the test
// harness uses them as instance identity references so it can never kill a same-name pid that
// was reused by another process after the original exited. A missing/null fingerprint means NO
// kill authority for that pid (fail-closed on the harness side). Started AFTER the close handler
// above is attached; its awaits happen on later loop turns and cannot delay event subscription.
// Structured completion sender (production contract above). Deliberately distinct stderr prefix
// (`orca-doubao-adapter-report[`): the exit-watcher contract matches `orca-doubao-adapter[nonce]:
// cli ...` lines only, so report notes can never be mistaken for exit markers.
const reportNote = (message) => {
  process.stderr.write(`orca-doubao-adapter-report[${EXIT_NONCE}]: ${message}\n`)
}
// `send` is a shell launcher (and `orca-dev` starts another Node process with spawnSync), so
// killing only `send` leaves the real sender alive to commit or retry after the adapter's deadline.
// Terminate the whole owned reporter tree and verify it is gone within a bounded cleanup window.
function terminateReporterTree(send) {
  const pid = send?.pid
  if (!pid) return Promise.resolve(false)
  const started = Date.now()
  const wait = (ms) => new Promise((resolveWait) => setTimeout(resolveWait, ms))
  const launcherGone = () => send.exitCode !== null || send.signalCode !== null
  const groupAlive = () => {
    if (process.platform === 'win32') return false
    try {
      process.kill(-pid, 0)
      return true
    } catch {
      return false
    }
  }
  const signalTree = (signal) => {
    try {
      if (process.platform === 'win32') {
        const killer = spawn('taskkill', ['/pid', String(pid), '/T', '/F'], {
          stdio: 'ignore', windowsHide: true
        })
        killer.on('error', () => {})
        return true
      }
      process.kill(-pid, signal)
      return true
    } catch {
      try {
        send.kill(signal)
        return true
      } catch {
        return false
      }
    }
  }
  if (!signalTree('SIGTERM')) return Promise.resolve(false)
  return (async () => {
    let escalated = false
    while (Date.now() - started < REPORT_TREE_CLEANUP_MS) {
      if (launcherGone() && !groupAlive()) return true
      if (!escalated && Date.now() - started >= REPORT_TREE_CLEANUP_MS / 2) {
        escalated = true
        if (process.platform !== 'win32' && groupAlive()) {
          try {
            process.kill(-pid, 'SIGKILL')
          } catch {
            // Already gone; the bounded check below confirms the verdict.
          }
        }
      }
      await wait(50)
    }
    return launcherGone() && !groupAlive()
  })()
}

const sendWorkerDoneReport = (replyText) => {
  const body = replyText.length > REPORT_BODY_MAX_CHARS
    ? replyText.slice(-REPORT_BODY_MAX_CHARS)
    : replyText
  const command = [
    `${reportConfig.cli} orchestration send`,
    `--from ${reportConfig.terminalHandle}`,
    '--type worker_done',
    `--task-id ${reportConfig.taskId}`,
    `--dispatch-id ${reportConfig.dispatchId}`,
    '--outcome succeeded',
    `--subject ${JSON.stringify(REPORT_SUBJECT)}`,
    '--body-file -'
  ].join(' ')
  return new Promise((resolve) => {
    let done = false
    let timedOut = false
    let send
    const finish = (result) => {
      if (done) return
      done = true
      clearTimeout(watchdog)
      resolve(result)
    }
    const watchdog = setTimeout(() => {
      timedOut = true
      // The reporter tree is ours: leaving it running would let a send we already reported as
      // unknown commit (or retry) after the adapter's own process exited.
      void terminateReporterTree(send).then((terminated) => {
        if (!terminated) {
          reportNote('worker_done report reporter tree cleanup did not finish within the bounded window.')
        }
        finish({ status: 'timeout' })
      })
    }, REPORT_SEND_TIMEOUT_MS)
    send = spawn(command, {
      shell: true,
      // POSIX: put the reporter shell in its own process group so the whole tree can be signalled.
      detached: process.platform !== 'win32',
      stdio: ['pipe', 'inherit', 'inherit'],
      windowsHide: true
    })
    send.stdin.on('error', () => {})
    send.stdin.end(body, 'utf8')
    send.on('error', (error) => finish({ status: 'spawn-failed', error: error.message }))
    send.on('exit', (code, signal) => {
      // A tree kill at the deadline makes the launcher exit nonzero; that is the deadline
      // verdict, not a separate send failure.
      if (timedOut) return
      if (code === 0 && !signal) finish({ status: 'sent' })
      else finish({ status: 'send-failed', code, signal })
    })
  })
}
// Harness-only observability for the report attempt (same gating as the pid receipt): argv shape
// and result, so a test can assert the adapter really attempted the production send and what
// became of it. Never written outside a fixture dir.
const recordReportAttempt = (attempt) => {
  if (!process.env.DOUBAO_FIXTURE_DIR) return
  try {
    writeFileSync(
      join(process.env.DOUBAO_FIXTURE_DIR, 'report-attempt.json'),
      JSON.stringify(attempt)
    )
  } catch {
    // Observability only; never affects the exit code or the report itself.
  }
}
const completeWithReport = async () => {
  const replyText = Buffer.concat(replyTail).toString('utf8').trim()
  if (replyText === '') {
    recordReportAttempt({ attempted: true, status: 'no-reply-text' })
    reportNote('no reply text on stdout; no worker_done report sent (finished_unverified).')
    return
  }
  recordReportAttempt({
    attempted: true,
    command: {
      cli: reportConfig.cli,
      from: reportConfig.terminalHandle,
      type: 'worker_done',
      taskId: reportConfig.taskId,
      dispatchId: reportConfig.dispatchId,
      outcome: 'succeeded'
    }
  })
  const result = await sendWorkerDoneReport(replyText)
  recordReportAttempt({ attempted: true, result })
  if (result.status === 'sent') {
    reportNote('worker_done report sent through the orchestration mail lane.')
  } else {
    // A timeout or send failure cannot prove the runtime rejected the report — the CLI may commit
    // before its own process exits, or retry after ours timed out. Do not assert a dispatch state
    // the adapter cannot observe.
    reportNote(`worker_done report outcome unknown (${result.status}); the runtime decides the dispatch state.`)
  }
}

if (harnessReceiptPath !== null && child.pid !== undefined) {
  pendingFingerprintWrite = (async () => {
    try {
      writeFileSync(
        harnessReceiptPath,
        JSON.stringify({ adapterPid: process.pid, shellPid: child.pid, runToken: process.env.DOUBAO_TEST_RUN_TOKEN ?? null, fingerprints: null })
      )
      const fingerprints = await captureFingerprints([process.pid, child.pid])
      writeFileSync(
        harnessReceiptPath,
        JSON.stringify({ adapterPid: process.pid, shellPid: child.pid, runToken: process.env.DOUBAO_TEST_RUN_TOKEN ?? null, fingerprints })
      )
    } catch {
      // Best-effort only; the immediate shellPid write above already landed or this is moot.
    }
  })()
}
