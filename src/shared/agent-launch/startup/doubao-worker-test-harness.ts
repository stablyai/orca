// Test-only lifecycle harness for the Doubao worker integration suites. NOT production code.
// Never imported by production; lives beside the tests it serves.
//
// Contract (review round 4, A-lane lifecycle fixes; base contract unchanged where marked):
//  - Process existence is a THREE-STATE verdict: alive / absent / unknown. A failed, timed-out,
//    or unparseable query is `unknown` — never folded into "not alive", which used to make a
//    failing tasklist look like a clean kill (fail-open). Parseability is proven, not assumed:
//    tasklist exit 0 with empty or malformed output is `unknown`, not `absent`.
//  - runBounded() never orphans the utility it spawns: on its deadline it kills the utility,
//    waits a bounded grace, escalates to taskkill /T /F, and reports the termination status in
//    the error reason. A timed-out utility is kind:'error' — never a success.
//  - The owned process set is only ever pids the test itself recorded: the spawn root plus pids
//    self-recorded by the production adapter and the fixture (adapter-pid.json, child-pids.json),
//    both stamped with a per-run token (DOUBAO_TEST_RUN_TOKEN). A receipt whose token does not
//    match this run's (reused recordDir, stale resume) is an ERROR: those pids are not named,
//    not killed, and the reap refuses to settle. Before any kill the harness re-queries the pid:
//    absent pids are skipped (never blind-killed), unknown queries are unverifiable, and an
//    alive pid whose tasklist image is not one this harness could have produced (node.exe /
//    cmd.exe for receipt pids, the root command's own image for the root) is treated as a
//    foreign, possibly reused pid — not killed, reported unverified. Existence and image are
//    only pre-filters: before any kill the harness also matches the pid's CREATION TIME (exact
//    instance identity) against the reference recorded at launch — the root instance captured at
//    the spawn event, and adapter-recorded fingerprints in the pid receipt. A same-name pid
//    reused by a different process has a different creation time and is NEVER killed; a pid
//    with no reference identity is never killed directly either (it is re-checked after tree
//    kills — a verified taskkill /T takes its subtree with it — and reported unverified if it
//    survives).
//  - A SPAWN milestone (markSpawned, wired automatically to the child 'spawn' event by
//    launchWorkerProcess) separates "spawn never happened" from "spawned, so a receipt was
//    expected and is lost": after the milestone, an unread receipt can no longer settle a reap
//    (unless the environment never enabled receipt hooks and the root is verified absent).
//    Readiness (awaitReady) is never the trigger — a child that exits before ready still
//    created a tree that must be accounted for.
//  - reap() is re-entrant, idempotent once settled, bounded in attempts, and preserves every
//    failure; callers throw on unsettled outcomes.
//  - awaitReady() races readiness text against process exit and a deadline, so an early crash
//    fails in milliseconds with the real exit code instead of stalling to the text timeout.
//  - The real-process suites are gated behind verifyProcessQuerySelfCheck(), which proves the
//    query/kill round-trip on THIS machine before any fixture is spawned; the gate is computed
//    lazily by the real-process suite only, never at module load. The probe's own cleanup is
//    bounded (kill → wait exit → taskkill escalation → absence poll) and an unverified cleanup
//    downgrades the self-check to failure — never a pass with a dangling probe.
import { spawn, type ChildProcess } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

export type PidVerdict =
  | { state: 'alive'; image?: string }
  | { state: 'absent' }
  | { state: 'unknown'; reason: string }

/** A process INSTANCE identity: the same pid can be reused by a different process after the
 *  original exits, so a live pid alone never proves ownership — the creation time does. */
export type ProcessInstance = { image: string; creationTimeMs: number; commandLine?: string }

export type InstanceVerdict =
  | { state: 'alive'; instance: ProcessInstance }
  | { state: 'absent' }
  | { state: 'unknown'; reason: string }

export type KillResult =
  | { state: 'killed' }
  | { state: 'not-found' }
  | { state: 'failed'; reason: string }
  | { state: 'unknown'; reason: string }

/** Injectable process boundary: the fault-injection suite substitutes fakes here. */
export type ProcessQuery = {
  queryPid: (pid: number) => Promise<PidVerdict>
  /** Instance identity of a pid: creation time (+image) distinguishes the recorded process
   *  from a same-name pid that was reused. Kill decisions REQUIRE this. */
  queryInstance: (pid: number) => Promise<InstanceVerdict>
  killTree: (pid: number) => Promise<KillResult>
}

export type BoundedRunResult =
  | { kind: 'exit'; code: number | null; stdout: string; stderr: string }
  | { kind: 'error'; reason: string; pid?: number }

export type BoundedRun = (args: { command: string[]; budgetMs: number }) => Promise<BoundedRunResult>

/** How long a timed-out utility gets to die after kill() before taskkill escalation. */
const UTILITY_KILL_GRACE_MS = 2_000
const UTILITY_ESCALATION_BUDGET_MS = 2_000
const UTILITY_EXIT_POLL_MS = 50

const sleep = (ms: number): Promise<void> => new Promise((resolveWait) => setTimeout(resolveWait, ms))

/**
 * Bounded command run. On the deadline the utility is killed, awaited, escalated to taskkill if
 * needed, and the outcome is kind:'error' with the termination status recorded — the spawned
 * utility can never outlive this call silently.
 *
 * Escalation is depth-limited to exactly ONE taskkill, spawned via a nested runBounded call
 * at escalationDepth 1 whose own deadline cleanup may never spawn another taskkill — that
 * path was previously an unbounded recursion (a timed-out taskkill re-entered the same
 * terminate path, nesting budgets without a fixed bound). Total reclamation wait is therefore
 * bounded: budgetMs + UTILITY_KILL_GRACE_MS + UTILITY_ESCALATION_BUDGET_MS + one grace window.
 * taskkill exit 0/128 is never treated as proof the original utility exited: the original
 * child's exit state is re-observed for a bounded window afterwards; anything unconfirmed
 * stays UNVERIFIED — a timeout can never become a success and an unknown pid state is never
 * reported absent.
 */
export function runBounded(args: { command: string[]; budgetMs: number }, escalationDepth = 0): Promise<BoundedRunResult> {
  return new Promise((resolveRun) => {
    let settled = false
    let timedOut = false
    let child: ChildProcess | null = null
    const finish = (result: BoundedRunResult) => {
      if (!settled) {
        settled = true
        clearTimeout(timer)
        resolveRun(result)
      }
    }
    const timer = setTimeout(() => {
      timedOut = true
      void terminateAndFinish(`timed out after ${args.budgetMs}ms`)
    }, args.budgetMs)
    const terminateAndFinish = async (reason: string): Promise<void> => {
      // Bounded termination of the utility: kill → wait exit → taskkill escalation. Either way
      // the verdict stays kind:'error' — a timed-out utility is never a successful result.
      if (child === null) {
        finish({ kind: 'error', reason })
        return
      }
      const pid = child.pid
      try {
        child.kill()
      } catch {
        // kill() on an already-dead or unkillable child must not mask the timeout itself.
      }
      const graceDeadline = Date.now() + UTILITY_KILL_GRACE_MS
      while (child.exitCode === null && child.signalCode === null && Date.now() < graceDeadline) {
        await sleep(UTILITY_EXIT_POLL_MS)
      }
      let status = 'utility terminated'
      if (child.exitCode === null && child.signalCode === null) {
        status = 'utility did not exit after kill'
        if (pid !== undefined) {
          if (escalationDepth >= 1) {
            // Fixed escalation depth: the nested taskkill's own deadline cleanup stops here —
            // spawning yet another taskkill was an unbounded recursion (each level adding its
            // own budget, so the outer call could never return in bounded time).
            status = 'utility termination UNVERIFIED after kill (escalation depth exhausted)'
          } else {
            const escalation = await runBounded(
              { command: ['taskkill', '/PID', String(pid), '/T', '/F'], budgetMs: UTILITY_ESCALATION_BUDGET_MS },
              escalationDepth + 1
            )
            // taskkill exit 0/128 alone is NOT proof the original utility exited: re-observe
            // the original child for a bounded window; only its own exit state is evidence.
            const postTaskkillDeadline = Date.now() + UTILITY_KILL_GRACE_MS
            while (child.exitCode === null && child.signalCode === null && Date.now() < postTaskkillDeadline) {
              await sleep(UTILITY_EXIT_POLL_MS)
            }
            status = child.exitCode !== null || child.signalCode !== null
              ? 'utility exit observed after taskkill escalation'
              : 'utility termination UNVERIFIED after taskkill escalation'
            // The nested helper's outcome is never silently dropped: if the taskkill itself
            // ended up UNVERIFIED (possibly still alive and unrecycled), that fact and its pid
            // survive in the verdict even when the original utility's exit was observed.
            if (escalation.kind === 'error' && escalation.pid !== undefined && escalation.reason.includes('UNVERIFIED')) {
              status += `; taskkill helper (pid ${escalation.pid}) termination UNVERIFIED — helper not recycled`
            }
          }
        }
      }
      finish({ kind: 'error', reason: `${reason}; ${status}${pid !== undefined ? ` (utility pid ${pid})` : ''}`, pid })
    }
    try {
      child = spawn(args.command[0], args.command.slice(1), { stdio: ['ignore', 'pipe', 'pipe'] })
    } catch (error) {
      finish({ kind: 'error', reason: `spawn threw: ${String(error)}` })
      return
    }
    let stdout = ''
    let stderr = ''
    child.stdout?.on('data', (chunk) => {
      stdout += String(chunk)
    })
    child.stderr?.on('data', (chunk) => {
      stderr += String(chunk)
    })
    // Every spawn gets an error handler and an exit record. After a timeout the timeout path
    // owns settling — a late exit of the killed utility must not overwrite the error verdict.
    child.once('error', (error) => {
      if (!timedOut) {
        finish({ kind: 'error', reason: error.message })
      }
    })
    child.once('exit', (code) => {
      if (!settled && !timedOut) {
        finish({ kind: 'exit', code, stdout, stderr })
      }
    })
  })
}

/**
 * Three-state tasklist CSV verdict (tasklist /FI "PID eq <pid>" /FO CSV /NH). A matching quoted
 * CSV row is `alive` with its image name; the documented INFO no-match line is `absent`; empty
 * output, a row that does not name the pid, or anything unparseable is `unknown` — never folded
 * into "not alive".
 */
export type TasklistParse =
  | { state: 'alive'; image: string }
  | { state: 'absent' }
  | { state: 'unknown'; reason: string }

export function parseTasklistVerdict(output: string, pid: number): TasklistParse {
  const lines = output.split('\n').map((line) => line.trim()).filter((line) => line !== '')
  let sawCsvRow = false
  for (const line of lines) {
    if (!line.startsWith('"')) continue
    sawCsvRow = true
    const fields = line.split('","')
    if (fields.length >= 2 && fields[1] === String(pid)) {
      return { state: 'alive', image: fields[0].replace(/^"/, '').toLowerCase() }
    }
  }
  if (sawCsvRow) {
    return { state: 'unknown', reason: `tasklist output had CSV rows but none matched pid ${pid}` }
  }
  const first = lines[0]
  if (first === undefined) {
    return { state: 'unknown', reason: 'tasklist exited 0 with empty output' }
  }
  // Locale-dependent no-match message (English "INFO:", Chinese "信息:").
  if (/^(INFO:|信息:)/i.test(first)) {
    return { state: 'absent' }
  }
  return { state: 'unknown', reason: `unparseable tasklist output: ${first.slice(0, 80)}` }
}

/** Parse one `Win32_Process` instance line: `FT=<filetime>` / `IMG=<name>` / `CL=<cmdline>`. */
export function parseInstanceOutput(output: string, pid: number): InstanceVerdict {
  const lines = output.split('\n').map((line) => line.trim())
  if (lines.includes('ABSENT')) {
    return { state: 'absent' }
  }
  const ftLine = lines.find((line) => line.startsWith('FT='))
  const imgLine = lines.find((line) => line.startsWith('IMG='))
  if (ftLine === undefined) {
    return { state: 'unknown', reason: `unparseable instance query output for pid ${pid}` }
  }
  const filetime = Number(ftLine.slice(3))
  // FILETIME is 100ns ticks since 1601-01-01 UTC; convert to ms first, then subtract the Unix
  // epoch offset (which is already in ms) — subtracting the offset first scales it 10,000× off.
  const creationTimeMs = Number.isFinite(filetime) && filetime > 0 ? filetime / 10_000 - 11_644_473_600_000 : NaN
  if (!Number.isFinite(creationTimeMs)) {
    return { state: 'unknown', reason: `instance query for pid ${pid} had no usable creation time` }
  }
  return {
    state: 'alive',
    instance: {
      image: (imgLine !== undefined ? imgLine.slice(4) : '').toLowerCase(),
      creationTimeMs,
      ...(lines.some((line) => line.startsWith('CL=')) ? { commandLine: lines.find((line) => line.startsWith('CL='))?.slice(3) } : {})
    }
  }
}

/** Real Windows process query: bounded async tasklist/taskkill/CIM with categorized failures.
 *  The low-level runners are injectable so fault tests exercise the runner/parser boundary. */
export type RealProcessQueryDeps = {
  run?: BoundedRun
  queryInstance?: (pid: number) => Promise<InstanceVerdict>
}

export function createRealProcessQuery(budgetMs = 5_000, deps: RealProcessQueryDeps = {}): ProcessQuery {
  const run = deps.run ?? runBounded
  return {
    async queryPid(pid: number): Promise<PidVerdict> {
      const result = await run({
        command: ['tasklist', '/FI', `PID eq ${pid}`, '/FO', 'CSV', '/NH'],
        budgetMs
      })
      if (result.kind === 'error') {
        return { state: 'unknown', reason: result.reason }
      }
      if (result.code !== 0) {
        return { state: 'unknown', reason: `tasklist exited ${result.code}: ${result.stderr.slice(0, 200)}` }
      }
      return parseTasklistVerdict(result.stdout, pid)
    },
    async queryInstance(pid: number): Promise<InstanceVerdict> {
      if (deps.queryInstance !== undefined) {
        return deps.queryInstance(pid)
      }
      // CIM instance query: exact creation FILETIME is the instance identity; the image and
      // command line ride along for ownership evidence. Bounded like every other utility run.
      const result = await run({
        command: [
          'powershell.exe',
          '-NoProfile',
          '-NonInteractive',
          '-Command',
          `$ErrorActionPreference='Stop'; $p = Get-CimInstance -ClassName Win32_Process -Filter "ProcessId=${pid}"; if ($null -eq $p) { Write-Output 'ABSENT' } else { Write-Output ("FT=" + $p.CreationDate.ToFileTime()); Write-Output ("IMG=" + $p.Name); Write-Output ("CL=" + $p.CommandLine) }`
        ],
        budgetMs
      })
      if (result.kind === 'error') {
        return { state: 'unknown', reason: `instance query failed: ${result.reason}` }
      }
      if (result.code !== 0) {
        return { state: 'unknown', reason: `instance query exited ${result.code}: ${result.stderr.slice(0, 200)}` }
      }
      return parseInstanceOutput(result.stdout, pid)
    },
    async killTree(pid: number): Promise<KillResult> {
      const result = await run({
        command: ['taskkill', '/PID', String(pid), '/T', '/F'],
        budgetMs
      })
      if (result.kind === 'error') {
        return { state: 'unknown', reason: result.reason }
      }
      // taskkill: 0 = terminated, 128 = process not found, anything else = refused.
      if (result.code === 0) return { state: 'killed' }
      if (result.code === 128) return { state: 'not-found' }
      return { state: 'failed', reason: `taskkill exited ${result.code}: ${result.stderr.slice(0, 200)}` }
    }
  }
}

export type OwnedPidReceipt =
  | {
      state: 'ok'
      adapterPid: number | null
      shellPid: number | null
      fixturePid: number | null
      fixturePpid: number | null
      runToken: string | null
      /** pid → creation time (epoch ms) recorded by the adapter or the fixture at launch. A
       *  missing/null entry means NO instance identity for that pid: no kill authority. */
      fingerprints: Record<string, number>
    }
  | { state: 'unread'; reason: string }
  | { state: 'error'; reason: string }

type RecordedPidsFile = {
  adapterPid?: number
  shellPid?: number
  runToken?: string | null
  fingerprints?: Record<string, number | null>
}

type FixturePidsFile = {
  pid?: number
  ppid?: number | null
  runToken?: string | null
  /** Launch-time instance identity captured by the fixture itself (see fake-doubao-cli.mjs). */
  fingerprints?: Record<string, number | null>
}

function pidOr(value: unknown): number | null {
  return typeof value === 'number' && Number.isInteger(value) && value > 0 ? value : null
}

function tokenOr(value: unknown): string | null {
  return typeof value === 'string' && value !== '' ? value : null
}

function fingerprintsOr(value: unknown): Record<string, number> {
  const out: Record<string, number> = {}
  if (value !== null && typeof value === 'object') {
    for (const [pid, time] of Object.entries(value as Record<string, unknown>)) {
      if (typeof time === 'number' && Number.isFinite(time) && time > 0) {
        out[pid] = time
      }
    }
  }
  return out
}

/**
 * Read the pids the adapter and fixture self-recorded. The fixture writes child-pids.json before
 * anything else, so a missing file usually means "not launched yet" (unread); a corrupt one means
 * we cannot name the set (error). Neither state is ever read as "no processes exist".
 */
export function readOwnedPidReceipt(recordDir: string): OwnedPidReceipt {
  let adapterPid: number | null = null
  let shellPid: number | null = null
  let runToken: string | null = null
  let fingerprints: Record<string, number> = {}
  let adapterSeen = false
  const adapterFile = join(recordDir, 'adapter-pid.json')
  if (existsSync(adapterFile)) {
    adapterSeen = true
    try {
      const parsed = JSON.parse(readFileSync(adapterFile, 'utf8')) as RecordedPidsFile
      adapterPid = pidOr(parsed.adapterPid)
      shellPid = pidOr(parsed.shellPid)
      runToken = tokenOr(parsed.runToken)
      fingerprints = fingerprintsOr(parsed.fingerprints)
      if (adapterPid === null) {
        return { state: 'error', reason: 'adapter-pid.json has no usable adapterPid' }
      }
    } catch (error) {
      return { state: 'error', reason: `adapter-pid.json unreadable: ${String(error)}` }
    }
  }
  const fixtureFile = join(recordDir, 'child-pids.json')
  if (!existsSync(fixtureFile)) {
    return adapterSeen
      ? { state: 'ok', adapterPid, shellPid, fixturePid: null, fixturePpid: null, runToken, fingerprints }
      : { state: 'unread', reason: 'no pid receipt written yet (fixture may not have launched)' }
  }
  try {
    const parsed = JSON.parse(readFileSync(fixtureFile, 'utf8')) as FixturePidsFile
    const fixturePid = pidOr(parsed.pid)
    if (fixturePid === null) {
      return { state: 'error', reason: 'child-pids.json has no usable pid' }
    }
    return {
      state: 'ok',
      adapterPid,
      shellPid,
      fixturePid,
      fixturePpid: pidOr(parsed.ppid),
      runToken: runToken ?? tokenOr(parsed.runToken),
      // Adapter-recorded identities win on conflict; fixture-only pids gain an identity here.
      // A pid with no fingerprint in either receipt still has no kill authority.
      fingerprints: { ...fingerprintsOr(parsed.fingerprints), ...fingerprints }
    }
  } catch (error) {
    return { state: 'error', reason: `child-pids.json unreadable: ${String(error)}` }
  }
}

export type ReapReport = {
  attempts: number
  receiptState: OwnedPidReceipt['state']
  receiptReason?: string
  killResults: { pid: number; state: KillResult['state']; reason?: string }[]
  unverified: { pid: number; reason: string }[]
  survivors: number[]
}

export type ReapOutcome = { settled: boolean; report: ReapReport }

function summarize(outcome: ReapOutcome): string {
  const parts: string[] = []
  if (outcome.report.survivors.length > 0) {
    parts.push(`surviving pids ${outcome.report.survivors.join(', ')}`)
  }
  if (outcome.report.unverified.length > 0) {
    parts.push(`unverifiable pids ${outcome.report.unverified.map((entry) => `${entry.pid} (${entry.reason})`).join(', ')}`)
  }
  const failed = outcome.report.killResults.filter((entry) => entry.state === 'failed')
  if (failed.length > 0) {
    parts.push(`failed kills ${failed.map((entry) => `${entry.pid} (${entry.reason ?? ''})`).join(', ')}`)
  }
  if (outcome.report.receiptState === 'error' || outcome.report.receiptState === 'unread') {
    parts.push(`owned-pid receipt ${outcome.report.receiptState}: ${outcome.report.receiptReason ?? ''}`)
  }
  return parts.length > 0 ? parts.join('; ') : 'reap did not settle (no detail recorded)'
}

const MAX_REAP_ATTEMPTS = 3
const REAP_POLL_MS = 250
/** Caller-facing teardown contract: an unsettled reap is a thrown failure, never a silent pass. */
export function assertReapSettled(outcome: ReapOutcome): void {
  if (!outcome.settled) {
    throw new Error(`worker tree teardown did not verify: ${summarize(outcome)}`)
  }
}

/** Images a receipt-recorded pid may legitimately show: this harness only launches node trees.
 *  Cheap pre-filter only — the kill decision is the creation-time instance match. */
const DEFAULT_RECEIPT_IMAGES = ['node.exe', 'cmd.exe']

/**
 * Owns the lifecycle of one spawned worker tree: the named pids are the spawn root plus every pid
 * the adapter/fixture recorded about themselves. reap() verifies INSTANCE ownership of each named
 * pid before killing it: existence (absent → skip, unknown → unverified), image allowlist, and —
 * decisively — a creation-time match against the reference recorded at launch. A same-name pid
 * reused by another process has a different creation time and is NEVER killed. Pids without any
 * reference identity are never killed directly; they are re-checked after tree kills (a verified
 * taskkill /T takes its subtree with it) and reported unverified if still alive.
 */
export type OwnedTreeGuard = {
  rootPid: () => number | undefined
  ownedPids: () => number[]
  /** Instance identity reference for the spawn root (creation time at spawn). Kill of the root
   *  requires this to match; without it the root is never killed (unverified unless absent). */
  setRootInstance: (instance: ProcessInstance | null) => void
  /** SPAWN milestone — replaces the old readiness-tied markLaunched. Once the process was
   *  actually created (child 'spawn' event / known pid), a missing pid receipt can no longer
   *  settle the reap: spawned-but-not-ready with a lost receipt is a failure, because the root
   *  exiting does not prove its descendants exited. Use receiptExpected:false to mark runs
   *  whose environment never enables the receipt hooks at all. */
  markSpawned: () => void
  /** Kill + verify the named tree. Idempotent once settled; bounded; failures preserved. */
  reap: (budgetMs?: number) => Promise<ReapOutcome>
}

export function createOwnedTreeGuard(args: {
  rootPid: number | undefined
  recordDir: string
  query: ProcessQuery
  /** Per-run identity the receipts must carry (recordDir reuse / stale resume detection). */
  runToken?: string
  /** tasklist image the root spawn must show (derived from command[0] by launchWorkerProcess). */
  expectedRootImage?: string
  /** Allowed images for receipt-recorded pids. Default: node.exe / cmd.exe. */
  receiptImages?: string[]
  /** Instance identity reference for the root recorded at spawn (creation time). */
  rootInstance?: ProcessInstance | null
  /** Whether the environment enables the pid-receipt hooks at all (env DOUBAO_FIXTURE_DIR set).
   *  Default true. When false, an unread receipt with a verified-absent root can settle. */
  receiptExpected?: boolean
}): OwnedTreeGuard {
  const { query } = args
  let spawned = false
  let receiptExpected = args.receiptExpected ?? true
  let rootInstance: ProcessInstance | null = args.rootInstance ?? null
  let settledOutcome: ReapOutcome | null = null
  let reapInFlight: Promise<ReapOutcome> | null = null
  const receiptImages = (args.receiptImages ?? DEFAULT_RECEIPT_IMAGES).map((image) => image.toLowerCase())
  // Receipt with the run-token identity check applied: a mismatching or tokenless receipt from
  // a reused recordDir is an error — its pids are never named, never killed.
  const effectiveReceipt = (): OwnedPidReceipt => {
    const receipt = readOwnedPidReceipt(args.recordDir)
    if (receipt.state !== 'ok') {
      return receipt
    }
    if (args.runToken !== undefined) {
      if (receipt.runToken === null) {
        return { state: 'error', reason: 'receipt is missing the run token (written by another run or an older format)' }
      }
      if (receipt.runToken !== args.runToken) {
        return {
          state: 'error',
          reason: `receipt run token mismatch (recordDir reused by another run): expected ${args.runToken}, found ${receipt.runToken}`
        }
      }
    }
    return receipt
  }
  const ownedPids = (): number[] => {
    const receipt = effectiveReceipt()
    if (receipt.state !== 'ok') {
      // No verifiable receipt: only the spawn root is named; the rest stays unverified.
      return args.rootPid !== undefined ? [args.rootPid] : []
    }
    return [...new Set([args.rootPid, receipt.adapterPid, receipt.shellPid, receipt.fixturePid, receipt.fixturePpid].filter(
      (value): value is number => typeof value === 'number'
    ))]
  }
  const allowedImagesFor = (pid: number): string[] | null => {
    if (pid === args.rootPid) {
      return args.expectedRootImage !== undefined ? [args.expectedRootImage.toLowerCase()] : null
    }
    return receiptImages
  }
  /** Reference creation time for a named pid: the root uses the spawn-captured instance; receipt
   *  pids use the adapter/fixture-recorded fingerprint. No reference → NO kill authority. */
  const referenceFor = (pid: number, receipt: OwnedPidReceipt): { creationTimeMs: number } | null => {
    if (pid === args.rootPid) {
      return rootInstance !== null ? { creationTimeMs: rootInstance.creationTimeMs } : null
    }
    if (receipt.state !== 'ok') return null
    const creationTimeMs = receipt.fingerprints[String(pid)]
    return typeof creationTimeMs === 'number' ? { creationTimeMs } : null
  }
  const reapOnce = async (attempt: number, budgetMs: number): Promise<ReapOutcome> => {
    const receipt = effectiveReceipt()
    const pids = ownedPids()
    const killResults: ReapReport['killResults'] = []
    const ownershipIssues: ReapReport['unverified'] = []
    // Kill boundary: instance identity REQUIRED before every kill. An absent pid is skipped
    // (nothing to kill); an unknown existence query, a foreign image, a missing reference
    // fingerprint, or a creation-time mismatch (same-name pid reuse) is recorded as unverified
    // and NEVER killed. Only the exact process instance recorded at launch is killable.
    for (const pid of pids) {
      const verdict = await query.queryPid(pid)
      if (verdict.state === 'absent') {
        continue
      }
      if (verdict.state === 'unknown') {
        ownershipIssues.push({ pid, reason: verdict.reason })
        continue
      }
      const allowed = allowedImagesFor(pid)
      if (allowed !== null && verdict.image !== undefined && !allowed.includes(verdict.image)) {
        ownershipIssues.push({
          pid,
          reason: `foreign image '${verdict.image}' (possible pid reuse; expected one of ${allowed.join(', ')}) — not killed`
        })
        continue
      }
      const reference = referenceFor(pid, receipt)
      if (reference === null) {
        ownershipIssues.push({ pid, reason: 'no instance identity reference (launch-time fingerprint missing) — not killed' })
        continue
      }
      const instance = await query.queryInstance(pid)
      if (instance.state === 'absent') {
        continue
      }
      if (instance.state === 'unknown') {
        ownershipIssues.push({ pid, reason: `instance identity unverified: ${instance.reason} — not killed` })
        continue
      }
      const imageMatches = instance.instance.image === '' || allowed === null || allowed.includes(instance.instance.image)
      if (!imageMatches) {
        ownershipIssues.push({
          pid,
          reason: `foreign image at instance check '${instance.instance.image}' — not killed`
        })
        continue
      }
      if (instance.instance.creationTimeMs !== reference.creationTimeMs) {
        ownershipIssues.push({
          pid,
          reason: `instance identity mismatch (pid reused by a different process: recorded creation ${reference.creationTimeMs}, live creation ${instance.instance.creationTimeMs}) — not killed`
        })
        continue
      }
      const kill = await query.killTree(pid)
      killResults.push(
        kill.state === 'failed' || kill.state === 'unknown'
          ? { pid, state: kill.state, reason: kill.reason }
          : { pid, state: kill.state }
      )
    }
    const deadline = Date.now() + budgetMs
    const survivors: number[] = []
    const unverified: ReapReport['unverified'] = []
    for (;;) {
      survivors.length = 0
      unverified.length = 0
      const survivorVerdicts = new Map<number, string>()
      for (const pid of pids) {
        const verdict = await query.queryPid(pid)
        if (verdict.state === 'absent') {
          survivorVerdicts.set(pid, 'absent')
          continue
        }
        if (verdict.state === 'alive') {
          survivorVerdicts.set(pid, 'alive')
          survivors.push(pid)
        } else {
          survivorVerdicts.set(pid, 'unknown')
          unverified.push({ pid, reason: verdict.reason })
        }
      }
      const combinedUnverified = [...unverified]
      for (const issue of ownershipIssues) {
        if (!combinedUnverified.some((entry) => entry.pid === issue.pid)) {
          combinedUnverified.push(issue)
        }
      }
      // Receipt expectation is tied to the SPAWN fact, not readiness: once the process was
      // actually created, a missing receipt is lost evidence — the root exiting does not prove
      // its descendants exited, so the reap refuses to settle. Only when no process was ever
      // created (spawn never proven), or the environment never enabled receipt hooks at all AND
      // the root is verified absent, can an unread receipt be "nothing to track".
      const receiptAllowsSettle = receipt.state === 'ok'
        || (receipt.state === 'unread'
          && (!spawned || (!receiptExpected && pids.length > 0 && pids.every((pid) => survivorVerdicts.get(pid) === 'absent'))))
      if (survivors.length === 0 && combinedUnverified.length === 0 && receiptAllowsSettle) {
        // Absence proved for every named pid and the receipt state supports settling: a clean,
        // readable receipt, or no receipt at all before the launch milestone (nothing
        // self-recording ever announced). A corrupt or stale receipt can NEVER settle.
        return {
          settled: true,
          report: {
            attempts: attempt,
            receiptState: receipt.state,
            ...(receipt.state === 'unread' && receipt.reason !== undefined
              ? { receiptReason: receipt.reason }
              : {}),
            killResults,
            unverified: combinedUnverified,
            survivors
          }
        }
      }
      if (Date.now() > deadline) {
        break
      }
      await sleep(REAP_POLL_MS)
    }
    const reportReceipt: OwnedPidReceipt =
      receipt.state === 'unread' && spawned
        ? { state: 'unread', reason: spawned && receiptExpected
            ? 'spawn milestone passed (markSpawned) but no pid receipt exists — spawned tree with lost receipt evidence, cannot settle'
            : 'no pid receipt exists and the root did not verify absent — cannot settle' }
        : receipt
    const deadlineUnverified = [...unverified]
    for (const issue of ownershipIssues) {
      if (!deadlineUnverified.some((entry) => entry.pid === issue.pid)) {
        deadlineUnverified.push(issue)
      }
    }
    return {
      settled: false,
      report: {
        attempts: attempt,
        receiptState: reportReceipt.state,
        ...(reportReceipt.state !== 'ok' && reportReceipt.reason !== undefined
          ? { receiptReason: reportReceipt.reason }
          : {}),
        killResults,
        unverified: deadlineUnverified,
        survivors
      }
    }
  }
  const reap = async (budgetMs = 10_000): Promise<ReapOutcome> => {
    if (settledOutcome) {
      return settledOutcome
    }
    if (reapInFlight) {
      return reapInFlight
    }
    reapInFlight = (async () => {
      let last: ReapOutcome | null = null
      for (let attempt = 1; attempt <= MAX_REAP_ATTEMPTS; attempt += 1) {
        last = await reapOnce(attempt, budgetMs)
        if (last.settled) {
          settledOutcome = last
          return last
        }
        // Retry only when something might still respond to another kill round (survivors);
        // unverifiable pids cannot be fixed by retrying, but one more bounded pass is cheap
        // and keeps the report honest about the final state.
      }
      return last as ReapOutcome
    })()
    try {
      return await reapInFlight
    } finally {
      reapInFlight = null
    }
  }
  return {
    rootPid: () => args.rootPid,
    ownedPids,
    setRootInstance: (instance: ProcessInstance | null) => {
      rootInstance = instance
    },
    markSpawned: () => {
      spawned = true
    },
    reap
  }
}

export type ExitInfo = { code: number; signal: NodeJS.Signals | null }

/** A test-owned worker process with a unified exit record and a guard-backed dispose. */
export type WorkerProcess = {
  pid: number | undefined
  writeLine: (line: string) => void
  stdoutText: () => string
  stderrText: () => string
  /** Settled exit info once the process exited or failed to spawn; null while running. */
  settledExit: () => ExitInfo | { spawnError: string } | null
  exited: Promise<ExitInfo>
  ownedPids: () => number[]
  dispose: () => Promise<void>
}

export function launchWorkerProcess(args: {
  command: string[]
  env: Record<string, string>
  cwd: string
  recordDir: string
  query?: ProcessQuery
  runToken?: string
}): WorkerProcess {
  const query = args.query ?? createRealProcessQuery()
  // Offline fixtures inherit only OS launch essentials, never installed reporter settings,
  // credentials or NODE_OPTIONS hooks. Receipts stay in the explicit case temp root (shared
  // with the daemon reader in RPC fixtures), or otherwise in the case record directory.
  const launchEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|systemroot|windir|comspec|pathext)$/i.test(key)
  ))
  const caseTempDir = args.env.TEMP ?? args.recordDir
  const child = spawn(args.command[0], args.command.slice(1), {
    cwd: args.cwd,
    env: {
      ...launchEnv,
      ...args.env,
      ORCA_ORCHESTRATION_REPORT: '0',
      TEMP: caseTempDir,
      TMP: caseTempDir,
      TMPDIR: caseTempDir
    },
    stdio: ['pipe', 'pipe', 'pipe']
  })
  const stdoutChunks: string[] = []
  const stderrChunks: string[] = []
  child.stdout?.on('data', (chunk) => stdoutChunks.push(String(chunk)))
  child.stderr?.on('data', (chunk) => stderrChunks.push(String(chunk)))
  let settled = false
  let exitInfo: ExitInfo | { spawnError: string } | null = null
  const exited = new Promise<ExitInfo>((resolveExit, rejectExit) => {
    child.once('error', (error) => {
      if (!settled) {
        settled = true
        exitInfo = { spawnError: error.message }
        rejectExit(new Error(`worker process failed to spawn: ${error.message}`))
      }
    })
    // 'close' rather than 'exit': stdio is flushed by then, so a test that reads stderr right
    // after the exit has seen every byte the process wrote (a shell's complaint can lag 'exit').
    child.once('close', (code, signal) => {
      if (!settled) {
        settled = true
        // A signal-ended tree still yields an exit record; assertions decide what it means.
        exitInfo = { code: code ?? -1, signal }
        resolveExit(exitInfo)
      }
    })
  })
  // Windows image names always carry .exe; command[0] may be given bare ("node").
  const rawRootImage = basename(args.command[0]).toLowerCase()
  const expectedRootImage = rawRootImage.endsWith('.exe') ? rawRootImage : `${rawRootImage}.exe`
  const guard = createOwnedTreeGuard({
    rootPid: child.pid,
    recordDir: args.recordDir,
    query,
    ...(args.runToken !== undefined ? { runToken: args.runToken } : {}),
    expectedRootImage,
    // Receipt hooks are enabled only when the environment carries DOUBAO_FIXTURE_DIR; without
    // them no receipt can ever exist, so an unread receipt must not block settling.
    receiptExpected: args.env.DOUBAO_FIXTURE_DIR !== undefined
  })
  // SPAWN milestone + root instance identity, both tied to the actual process creation event —
  // never to readiness. The instance reference (exact creation time) is captured as close to
  // spawn as possible; if it cannot be captured, the root has no kill authority (fail-closed).
  child.once('spawn', () => {
    guard.markSpawned()
    if (child.pid !== undefined) {
      void query.queryInstance(child.pid).then((verdict) => {
        // If the child has already exited by the time this (possibly delayed) identity query
        // resolves, the verdict may describe a same-name pid that REUSED the exited process.
        // Installing it would hand the guard kill authority over a foreign process — fail
        // closed: no reference, no kill authority (an exited root has nothing to kill).
        if (settled || child.exitCode !== null || child.signalCode !== null) {
          guard.setRootInstance(null)
          return
        }
        guard.setRootInstance(verdict.state === 'alive' ? verdict.instance : null)
      })
    }
  })
  const dispose = async (): Promise<void> => {
    assertReapSettled(await guard.reap())
  }
  return {
    pid: child.pid,
    writeLine: (line: string) => {
      if (!child.stdin) {
        throw new Error('worker stdin was not captured at launch')
      }
      child.stdin.write(`${line}\n`)
    },
    stdoutText: () => stdoutChunks.join(''),
    stderrText: () => stderrChunks.join(''),
    settledExit: () => exitInfo,
    exited,
    ownedPids: guard.ownedPids,
    dispose
  }
}

export const READY_MARKER = 'DOUBAO_WORKER_READY'

/**
 * Unified readiness wait: resolves on the readiness marker, rejects the moment the process exits
 * first (with the real exit info), rejects at the deadline. No path stalls to the full budget
 * when the worker already died, and timeout/crash are distinguishable failures.
 */
export function awaitReady(worker: WorkerProcess, budgetMs = 20_000): Promise<void> {
  const deadline = Date.now() + budgetMs
  return new Promise((resolveReady, rejectReady) => {
    const tick = () => {
      const settled = worker.settledExit()
      if (worker.stdoutText().includes(READY_MARKER)) {
        resolveReady()
        return
      }
      if (settled !== null) {
        const detail = 'spawnError' in settled
          ? `spawn error: ${settled.spawnError}`
          : `exit code ${settled.code}`
        rejectReady(new Error(`worker ${detail} before reporting ${READY_MARKER}`))
        return
      }
      if (Date.now() > deadline) {
        rejectReady(new Error(`worker did not report ${READY_MARKER} within ${budgetMs}ms`))
        return
      }
      setTimeout(tick, 50)
    }
    tick()
  })
}

/** Await exit with a bounded, rejecting timeout — no null exit codes can leak into assertions. */
export async function awaitExit(worker: WorkerProcess, budgetMs = 20_000): Promise<ExitInfo> {
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    return await Promise.race([
      worker.exited,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('worker process did not exit within its budget')), budgetMs)
      })
    ])
  } finally {
    if (timer) {
      clearTimeout(timer)
    }
  }
}

/** Type-guarded exit-code assertion helper (kept out of vitest so fault tests can reuse it). */
export function exitCodeOf(exit: ExitInfo): number {
  if (typeof exit.code !== 'number') {
    throw new Error(`exit code was not a number: ${JSON.stringify(exit)}`)
  }
  return exit.code
}

/** Minimal probe handle the self-check needs; injectable so pure fault tests need no processes. */
export type SelfCheckProbe = {
  pid?: number
  exitCode: number | null
  killed: boolean
  kill: () => void
  once: (event: string, listener: () => void) => void
}

export type ProcessQuerySelfCheck =
  | { ok: true }
  | { ok: false; reason: string }

export type SelfCheckOptions = { spawnProbe?: () => SelfCheckProbe }

const PROBE_CLEANUP_BUDGET_MS = 5_000
const PROBE_CLEANUP_POLL_MS = 100

/**
 * Bounded probe cleanup: kill → wait exit → taskkill escalation → explicit absence verdict.
 * Returns a status string; "terminated and verified absent" is the only clean outcome.
 */
async function boundedProbeCleanup(
  query: ProcessQuery,
  probe: SelfCheckProbe,
  probeRef: ProcessInstance | null
): Promise<string> {
  if (probe.exitCode !== null) {
    // Already exited; confirm absence explicitly instead of assuming it.
    const absenceDeadline = Date.now() + 3_000
    for (;;) {
      if (probe.pid === undefined) return 'terminated and verified absent'
      const verdict = await query.queryPid(probe.pid)
      if (verdict.state === 'absent') return 'terminated and verified absent'
      if (verdict.state === 'unknown') return `absence unverifiable after exit: ${verdict.reason}`
      if (Date.now() > absenceDeadline) return 'probe still queryable 3s after reported exit'
      await sleep(PROBE_CLEANUP_POLL_MS)
    }
  }
  probe.kill()
  const exitDeadline = Date.now() + PROBE_CLEANUP_BUDGET_MS
  while (probe.exitCode === null && Date.now() < exitDeadline) {
    await sleep(PROBE_CLEANUP_POLL_MS)
  }
  if (probe.exitCode === null && probe.pid !== undefined) {
    // Kill boundary discipline applies to the probe too: taskkill escalation only on a
    // creation-time-verified instance (the handle kill above already proved ours);
    // mismatched or unknown identity → no escalation, cleanup reported unverified.
    // NO reference at all (identity never captured) → no numeric-PID taskkill either:
    // without a fingerprint the pid may already be foreign — never kill blind.
    let escalate = false
    if (probeRef !== null) {
      const instance = await query.queryInstance(probe.pid)
      escalate = instance.state === 'alive' && instance.instance.creationTimeMs === probeRef.creationTimeMs
    }
    if (!escalate) {
      return `probe taskkill escalation skipped: instance identity unverifiable (fail-closed)`
    }
    const kill = await query.killTree(probe.pid)
    if (kill.state !== 'killed' && kill.state !== 'not-found') {
      return `taskkill escalation did not terminate the probe: ${kill.state}${'reason' in kill ? ` ${kill.reason}` : ''}`
    }
  }
  const absenceDeadline = Date.now() + 3_000
  for (;;) {
    if (probe.pid === undefined) return 'terminated and verified absent'
    const verdict = await query.queryPid(probe.pid)
    if (verdict.state === 'absent') return 'terminated and verified absent'
    if (verdict.state === 'unknown') return `probe absence unverifiable during cleanup: ${verdict.reason}`
    if (Date.now() > absenceDeadline) return 'probe still alive after bounded cleanup'
    await sleep(PROBE_CLEANUP_POLL_MS)
  }
}

const CLEAN = 'terminated and verified absent'

/**
 * Safety gate for real-process suites: prove on THIS machine that a pid query, a kill, and an
 * absence verdict round-trip correctly before any fixture is spawned. Any `unknown` fails the
 * gate; the suites then skip with the recorded reason instead of asserting against a broken
 * process query. The probe is injectable so the fault-injection suite can prove this contract
 * with zero real processes; the real probe's cleanup is bounded and an unverified cleanup
 * downgrades the outcome to failure — never a pass with a dangling probe.
 */
export async function verifyProcessQuerySelfCheck(
  query: ProcessQuery,
  options: SelfCheckOptions = {}
): Promise<ProcessQuerySelfCheck> {
  const selfVerdict = await query.queryPid(process.pid)
  if (selfVerdict.state !== 'alive') {
    return {
      ok: false,
      reason: `tasklist query could not confirm this test process (pid ${process.pid}) is alive: ${
        selfVerdict.state === 'unknown' ? selfVerdict.reason : 'reported absent'
      }`
    }
  }
  // Round-trip a probe child: spawn → alive → kill → absent, each an explicit verdict.
  const probe = options.spawnProbe !== undefined
    ? options.spawnProbe()
    : spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
  probe.once('error', () => {})
  let okResult = false
  let failReason: string | null = null
  let cleanupStatus = CLEAN
  let probeRef: ProcessInstance | null = null
  try {
    if (probe.pid === undefined) {
      failReason = 'probe child did not spawn'
    } else {
      const aliveVerdict = await query.queryPid(probe.pid)
      if (aliveVerdict.state !== 'alive') {
        failReason = `probe child not seen alive: ${
          aliveVerdict.state === 'unknown' ? aliveVerdict.reason : 'reported absent'
        }`
      } else {
        // Instance identity reference for the probe, captured while the pid is still ours;
        // the kill below only proceeds when the live instance still matches this creation time.
        // A probe that already exited before the identity query resolves may be seeing a
        // same-name pid-reused instance — such a delayed result is never adopted as reference.
        const refVerdict = await query.queryInstance(probe.pid)
        if (refVerdict.state !== 'alive') {
          failReason = `probe instance identity unverifiable: ${
            refVerdict.state === 'unknown' ? refVerdict.reason : 'reported absent'
          }`
        } else if (probe.exitCode !== null) {
          failReason = 'probe exited before identity capture — delayed instance reference refused (fail-closed)'
        } else {
          probeRef = refVerdict.instance
          const instanceRecheck = await query.queryInstance(probe.pid)
          if (probe.exitCode !== null) {
            // The second check must never grant kill authority detached from the original
            // child still being alive this round: an exited probe's pid may be foreign now.
            failReason = 'probe exited after identity capture — kill refused (fail-closed)'
          } else if (
            instanceRecheck.state !== 'alive'
            || instanceRecheck.instance.creationTimeMs !== probeRef.creationTimeMs
          ) {
            failReason = 'probe instance changed between reference capture and kill (possible pid reuse) — kill refused'
          } else {
        const kill = await query.killTree(probe.pid)
        if (kill.state !== 'killed') {
          failReason = `probe kill did not terminate: ${kill.state} ${'reason' in kill ? kill.reason : ''}`
        } else {
          const absenceDeadline = Date.now() + 10_000
          for (;;) {
            const absent = await query.queryPid(probe.pid)
            if (absent.state === 'absent') {
              okResult = true
              break
            }
            if (absent.state === 'unknown') {
              failReason = `probe absence unverifiable: ${absent.reason}`
              break
            }
            if (Date.now() > absenceDeadline) {
              failReason = 'probe still alive 10s after kill'
              break
            }
            await sleep(200)
          }
        }
          }
        }
      }
    }
  } finally {
    cleanupStatus = await boundedProbeCleanup(query, probe, probeRef)
  }
  // An unverified cleanup is never a pass — even a round-trip that succeeded cannot leave a
  // possibly-live probe behind, and a failed check keeps its real reason plus the cleanup state.
  if (okResult && cleanupStatus !== CLEAN) {
    return { ok: false, reason: `self-check round-trip passed but probe cleanup unverified: ${cleanupStatus}` }
  }
  if (!okResult && cleanupStatus !== CLEAN) {
    return { ok: false, reason: `${failReason}; probe cleanup unverified: ${cleanupStatus}` }
  }
  return okResult ? { ok: true } : { ok: false, reason: failReason as string }
}

/** Isolated evidence root for one case; mkdtemp gives race-safe unique dirs (exclusive create).
 *  Absolute: a fake-CLI path rides inside a user-configured command, and node resolves it against
 *  the spawned shell's cwd, so a relative path would double up. */
export function newDoubaoCaseDir(label: string): string {
  const root = resolve(
    __dirname,
    '../../../../tmp-evidence',
    `doubao-worker-integration ${new Date().toISOString().replace(/[:.]/g, '-')}`
  )
  mkdirSync(root, { recursive: true })
  return mkdtempSync(join(root, `${label}-`))
}

/** Exclusive per-launch record dir: no two launches share receipts (the run token would otherwise
 *  be the only defense against reading another run's receipt). */
export function newDoubaoRecordDir(caseDir: string, label?: string): string {
  const recordDir = label !== undefined ? join(caseDir, `records-${label}`) : join(caseDir, 'records')
  mkdirSync(recordDir, { recursive: true })
  return recordDir
}
