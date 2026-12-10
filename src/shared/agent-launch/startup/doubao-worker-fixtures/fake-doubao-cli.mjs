// Doubao worker adapter FIXTURE CLI — implements the REAL Doubao one-shot protocol shape only.
// This is NOT a real Doubao implementation. It stands in for the real CLI behind the production
// adapter and validates the protocol Orca must produce (see
// docs/contributions/doubao-worker-adapter-protocol.md and cli-help.txt citations there):
//   the CLI is invoked with trailing argv `-p -` and the COMPLETE task prompt arrives on stdin
//   (UTF-8, non-empty) — the same one-shot contract the installed Doubao CLI documents.
// Marker strings (DOUBAO_WORKER_*) are FIXTURE markers: only this test adapter interprets them;
// nothing claims the real Doubao emits them.
//
// Orca-side contract (delivered by Orca's production adapter at spawn):
//   argv tail `-p -`                 one-shot prompt via stdin
//   stdin                            task text, byte-exact (leading/trailing whitespace and CRLF preserved)
//   ORCA_DOUBAO_PREFILL              also present in the environment (diagnostic receipt only)
// Harness-only inputs (provided by the integration test, not part of the Orca plan):
//   DOUBAO_FIXTURE_DIR               isolated record directory for receipts/results
//   DOUBAO_FIXTURE_SESSION           session identity for resume/continue fixture validation
//   DOUBAO_FIXTURE_CONTINUE_LATEST   enables the test-only `-c -p -` argv expectation
//   DOUBAO_TEST_RUN_TOKEN            run identity stamped into child-pids.json so the lifecycle
//                                    harness can detect a stale receipt from a reused recordDir
// User-configured command override arguments (ride ORCA_DOUBAO_CLI, adapter appends protocol args):
//   --mode ok|fail|hang              behavior selector
// Resume protocol: the adapter supplies `--resume <session-id> -p -`; no fixture-only state flag.
//
// Explicit readiness:  prints DOUBAO_WORKER_READY before consuming the task.
// Session identity:    emits the real-shaped JSON event {"type":"session","session_id":"..."} on stderr.
// Normal completion:   writes result.json {status:"completed",...} and exits 0.
// Visible failure:     writes result.json {status:"failed",exit:3}, prints DOUBAO_WORKER_FAILED on stderr, exits 3.
// Hang:                prints READY then stays alive until killed; never writes result.json.
import * as fsSync from 'node:fs'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

function writeOut(text) {
  // Synchronous writes so markers survive process.exit on Windows pipes.
  fsSync.writeSync(1, text)
}
function writeErr(text) {
  fsSync.writeSync(2, text)
}

const argv = process.argv.slice(2)
const mode = argv.includes('--mode') ? argv[argv.indexOf('--mode') + 1] : 'ok'
const sessionId = process.env.DOUBAO_FIXTURE_SESSION ?? 'fixture-session-default'
const continueLatest = process.env.DOUBAO_FIXTURE_CONTINUE_LATEST === '1'
const continueLatestArgs = continueLatest ? ['-c'] : []
const resumeIndex = argv.indexOf('--resume')
const resumeSessionId = resumeIndex >= 0 ? argv[resumeIndex + 1] : undefined
const protocolArgs = resumeSessionId === undefined
  ? [...continueLatestArgs, '-p', '-']
  : ['--resume', resumeSessionId, '-p', '-']
const recordDir = process.env.DOUBAO_FIXTURE_DIR
if (!recordDir) {
  writeErr('DOUBAO_WORKER_ERROR missing DOUBAO_FIXTURE_DIR\n')
  process.exit(2)
}

// Subtree verification fixture: the harness may only ever kill/verify processes this file recorded
// (its own pid and the adapter parent pid); it never sweeps globally. The launch-time fingerprint
// is captured here, before readiness, so the harness can verify this exact instance at cleanup.
// A failed capture stays absent — the harness then refuses to kill this pid (fail-closed).
const childReceiptPath = join(recordDir, 'child-pids.json')
const childReceipt = {
  pid: process.pid,
  ppid: process.ppid ?? null,
  mode,
  runToken: process.env.DOUBAO_TEST_RUN_TOKEN ?? null
}
writeFileSync(childReceiptPath, JSON.stringify(childReceipt))

async function captureFingerprints(pids) {
  const out = {}
  for (const pid of pids) {
    out[String(pid)] = null
  }
  try {
    const { execFile } = await import('node:child_process')
    const { promisify } = await import('node:util')
    const run = promisify(execFile)
    const filter = pids.map((pid) => `ProcessId=${pid}`).join(' or ')
    const { stdout } = await run(
      'powershell.exe',
      ['-NoProfile', '-NonInteractive', '-Command',
        `$ErrorActionPreference='Stop'; Get-CimInstance -ClassName Win32_Process -Filter "${filter}" | ForEach-Object { Write-Output ("FT=" + $_.ProcessId + "," + $_.CreationDate.ToFileTime()) }`],
      { timeout: 10_000, windowsHide: true }
    )
    for (const line of stdout.split('\n').map((line) => line.trim())) {
      const match = /^FT=(\d+),(\d+)$/.exec(line)
      if (match !== null) {
        // FILETIME is 100 ns ticks: scale to ms BEFORE subtracting the epoch offset, which is
        // already in milliseconds (the production adapter converts the same way).
        out[match[1]] = Number(match[2]) / 10_000 - 11_644_473_600_000
      }
    }
  } catch {
    // Fingerprints stay null: no instance identity means no kill authority for that pid.
  }
  return out
}

await (async () => {
  try {
    const fingerprints = await captureFingerprints([process.pid])
    writeFileSync(childReceiptPath, JSON.stringify({ ...childReceipt, fingerprints }))
  } catch {
    // Best-effort only; the initial receipt remains usable, with no kill authority for this pid.
  }
})()

// Real-protocol argv shape: the one-shot CLI contract is trailing `-p -` (adapter-appended).
// Any other shape is a visible failure the test layer reads from result.json — never a pass.
const expectedArgv = [...(argv[0] === '--mode' ? ['--mode', mode] : []), ...protocolArgs]
const validProtocolArgv = JSON.stringify(argv) === JSON.stringify(expectedArgv) &&
  (resumeSessionId === undefined || resumeSessionId === sessionId)
if (!validProtocolArgv) {
  writeErr('DOUBAO_WORKER_FAILED unexpected argv (expected initial or resume protocol args)\n')
  writeFileSync(
    join(recordDir, 'result.json'),
    JSON.stringify({ status: 'failed', exit: 3, reason: 'unexpected_argv', argv })
  )
  process.exit(3)
}

// The fake stands in for the documented provider event, not an Orca/session-file protocol.
writeErr(`${JSON.stringify({ type: 'session', session_id: sessionId })}\n`)
writeOut('DOUBAO_WORKER_READY\n')

if (mode === 'hang') {
  // Stay alive until the harness kills this worker; never write result.json, never consume stdin.
  writeFileSync(join(recordDir, 'started-hang.json'), JSON.stringify({ sessionId, mode }))
  setInterval(() => {}, 30_000)
} else {
  const run = resumeSessionId === undefined ? 1 : 2

  // Read the COMPLETE prompt from stdin as raw bytes (real `-p -` contract): byte-exact receipt.
  // Chunks arrive as Buffers by default — setEncoding('buffer') is not a valid encoding name.
  const stdinChunks = []
  let stdinBytes = 0
  let taskBuf = null
  const consumeStdin = new Promise((resolveStdin) => {
    process.stdin.on('data', (chunk) => {
      stdinChunks.push(chunk)
      stdinBytes += chunk.length
    })
    process.stdin.on('end', () => {
      taskBuf = Buffer.concat(stdinChunks)
      resolveStdin()
    })
    // A closed or unreadable stdin still terminates the wait; the byte count records it.
    process.stdin.on('error', () => resolveStdin())
  })
  await consumeStdin
  const task = taskBuf && taskBuf.length > 0 ? taskBuf : null

  // Verbatim receipt: exact received bytes, no reinterpretation, no re-encoding.
  writeFileSync(join(recordDir, 'received-task.txt'), task ?? Buffer.alloc(0))
  writeFileSync(
    join(recordDir, 'received-meta.json'),
    JSON.stringify({
      argv,
      stdinBytes,
      taskStdinPresent: task !== null,
      taskEnvPresent: Object.prototype.hasOwnProperty.call(process.env, 'ORCA_DOUBAO_PREFILL'),
      charLength: task ? task.toString('utf8').length : 0,
      mode,
      run,
      sessionId,
      resumeSessionId: resumeSessionId ?? null
    })
  )

  if (mode === 'fail') {
    writeErr('DOUBAO_WORKER_FAILED\n')
    writeFileSync(join(recordDir, 'result.json'), JSON.stringify({ status: 'failed', exit: 3, run }))
    process.exit(3)
  }
  writeFileSync(
    join(recordDir, 'result.json'),
    JSON.stringify({
      status: 'completed',
      exit: 0,
      run,
      sessionId,
      resumeSessionId: resumeSessionId ?? null,
      stdinBytes,
      receivedCharLength: task ? task.toString('utf8').length : 0
    })
  )
  process.exit(0)
}
