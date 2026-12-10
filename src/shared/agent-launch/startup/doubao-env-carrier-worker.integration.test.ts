// Offline integration acceptance for the Doubao managed-worker path (owner item 21, review round 2).
// Layer under test: the REAL worker launch/delivery chain below the daemon orchestration DB and GUI —
//   resolveConfiguredWorkerAgent → buildAgentStartupPlan (env-carrier + production adapter) →
//   stageStartupCommand (typed delivery, GAP-A fixed) → real PowerShell 5.1 typed line →
//   real production adapter (doubao-worker-adapter.mjs) → fake underlying CLI, which enforces the
//   REAL Doubao one-shot protocol shape (trailing `-p -` argv, complete prompt on stdin) and marks
//   readiness/receipt/completion with FIXTURE-only markers.
// The state chain above this layer (dispatch rows, readiness settlement, outcome projection,
// recovery) is covered by doubao-worker-state-chain.integration.test.ts under
// src/main/runtime/rpc/methods/orchestration/worker/start/readiness/.
//
// Lifecycle hardening (review followup round 4, A-lane) — the harness lives in
// doubao-worker-test-harness.ts. SUITE SEPARATION: the fault-injection suite at the bottom is
// PURE — zero spawned processes, zero real queries; every process boundary (query, kill, probe,
// worker) is injected or faked. The only suite that spawns real processes is the gated dispatch
// suite below, and its gate (verifyProcessQuerySelfCheck) is computed LAZILY in its beforeAll —
// never at module load — so importing this file or running only fault tests spawns nothing.
//  - process existence is a three-state verdict (alive / absent / unknown); a failed OR
//    unparseable query is NEVER folded into "not alive" (empty tasklist output is unknown)
//  - runBounded() kills its utility on the deadline, waits bounded, escalates to taskkill, and
//    reports the termination status — a timed-out tasklist/taskkill can never be read as success
//  - every launch carries an exclusive run token (DOUBAO_TEST_RUN_TOKEN, harness-only env):
//    receipts are stamped with it, and a mismatching receipt (reused recordDir / stale resume)
//    is an error — its pids are never named or killed
//  - ownership is verified before every kill: absent pids are skipped (never blind-killed —
//    they may be reused), unknown queries and foreign tasklist images are reported unverified
//  - the SPAWN milestone (markSpawned, wired to the child 'spawn' event by launchWorkerProcess)
//    separates "spawn never happened" from "spawned, receipt expected and lost": after it, an
//    unread receipt cannot settle a reap — readiness is never the trigger
//  - the kill boundary requires INSTANCE identity: creation-time fingerprints captured at launch
//    (root instance + adapter-recorded receipt fingerprints) must match the live process, so a
//    same-name pid reused by another process is never killed
//  - dispose() is re-entrant, idempotent once settled, bounded in attempts, and preserves every
//    failure; awaitReady() races readiness against exit and deadline (early crash, spawn error,
//    and never-ready deadline all have explicit negative coverage on fakes)
//  - the gated real-process suites skip with the recorded gate reason if the query/kill
//    round-trip cannot be proven on this machine; no real Doubao, no network
import { beforeAll, describe, expect, it, type TestContext } from 'vitest'
import { spawn } from 'node:child_process'
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

import {
  assertReapSettled,
  awaitExit,
  awaitReady,
  createOwnedTreeGuard,
  createRealProcessQuery,
  exitCodeOf,
  launchWorkerProcess,
  parseInstanceOutput,
  parseTasklistVerdict,
  readOwnedPidReceipt,
  runBounded,
  verifyProcessQuerySelfCheck,
  type ExitInfo,
  type InstanceVerdict,
  type KillResult,
  type ProcessQuery,
  type ProcessQuerySelfCheck,
  type PidVerdict,
  type SelfCheckProbe,
  type WorkerProcess
} from './doubao-worker-test-harness'
import {
  agentPromptRidesLaunchCommand,
  buildAgentDraftLaunchPlan,
  buildAgentStartupPlan
} from './tui-agent-startup'
import { startupLineCarriesPrompt } from './startup-line-prompt-carry'
import { resolveDoubaoWorkerAdapterModule } from '../../../main/agent-launch/doubao-worker-adapter-module'
import { TUI_AGENT_CONFIG } from '../catalog/tui-agent-config'
import { TUI_AGENT_AUTO_PICK_ORDER } from '../catalog/tui-agent-selection'
import { resolveConfiguredWorkerAgent } from '../../../main/runtime/orchestration/workers/launch/configured-worker-agent-selector'
import { stageStartupCommand } from '../../shell/launch/startup-command-staging'

const FIXTURE_SOURCE = join(__dirname, 'doubao-worker-fixtures', 'fake-doubao-cli.mjs')
const ADAPTER_SOURCE = join(__dirname, 'doubao-worker-adapter.mjs')

// Task bytes that would be corrupted by any shell-concatenated delivery on Windows PS 5.1:
// embedded double quotes (GAP-B), backticks, dollar signs, CRLF, unicode — AND the leading and
// trailing whitespace the previous trimmedPrompt carrier dropped (review blocker 1).
const VERBATIM_TASK = [
  '  任务: he said "run it" and `kill $process` then ${expand} this',
  'second line after CRLF',
  'third line 🐲 end  '
].join('\r\n')

// Safety gate for the real-process suites: prove the pid query/kill/absence round-trip works on
// this machine before any fixture starts. LAZY: computed once, only when a real-process suite
// enters its beforeAll — importing this file (or running only the pure fault suite below)
// spawns no probe and runs no tasklist.
let PROCESS_QUERY_GATE: ProcessQuerySelfCheck | null = null
const processQueryGate = async (): Promise<ProcessQuerySelfCheck> => {
  if (PROCESS_QUERY_GATE === null) {
    PROCESS_QUERY_GATE = await verifyProcessQuerySelfCheck(createRealProcessQuery())
  }
  return PROCESS_QUERY_GATE
}

function newCaseDir(label: string): string {
  // Isolated evidence root per run; mkdtemp gives race-safe unique case dirs (exclusive create).
  // Absolute: the fake-CLI path rides inside the user-configured command override, and node
  // resolves it against the spawned shell's cwd — a relative path would double up.
  const root = resolve(
    __dirname,
    '../../../../tmp-evidence',
    `doubao-worker-integration ${new Date().toISOString().replace(/[:.]/g, '-')}`
  )
  mkdirSync(root, { recursive: true })
  return mkdtempSync(join(root, `${label}-`))
}

/** Copy the fixture into the case dir so the override path itself carries spaces. */
function installFixture(caseDir: string, fixtureBasename: string): string {
  const dirWithSpaces = join(caseDir, 'space path launcher')
  mkdirSync(dirWithSpaces, { recursive: true })
  const target = join(dirWithSpaces, fixtureBasename)
  copyFileSync(FIXTURE_SOURCE, target)
  return target
}

function newRecordDir(caseDir: string, label?: string): string {
  // Exclusive per-launch record dir: no two launches of a suite share receipts (the run token
  // would otherwise be the only line of defense against reading another run's receipt).
  const recordDir = label !== undefined ? join(caseDir, `records-${label}`) : join(caseDir, 'records')
  mkdirSync(recordDir, { recursive: true })
  return recordDir
}

function doubaoPlan(args: { prompt: string; override: string; adapterModulePath?: string | null }) {
  return buildAgentStartupPlan({
    agent: 'doubao',
    prompt: args.prompt,
    cmdOverrides: { doubao: args.override },
    platform: 'win32',
    // Same injection the Node-side callers do; defaults to the real resolver so these tests
    // exercise it end to end (override validation included).
    workerAdapterModulePath:
      args.adapterModulePath !== undefined ? args.adapterModulePath : resolveDoubaoWorkerAdapterModule()
  })
}

/** One typed-delivery worker run: real PS 5.1, real adapter, real fixture, real staging. */
function launchTypedWorker(args: {
  caseDir: string
  recordDir: string
  env: Record<string, string>
  runToken?: string
}): ReturnType<typeof launchWorkerProcess> {
  return launchWorkerProcess({
    command: ['powershell.exe', '-NoProfile', '-NoLogo', '-NonInteractive', '-Command', '-'],
    env: { ...args.env, ORCA_ORCHESTRATION_REPORT: '0' },
    cwd: args.caseDir,
    recordDir: args.recordDir,
    ...(args.runToken !== undefined ? { runToken: args.runToken } : {})
  })
}

/** The staged line and the exit line go to the shell's stdin, exactly like the real host types. */
function typeStartupAndExit(worker: ReturnType<typeof launchWorkerProcess>, launchCommand: string): void {
  const staged = stageStartupCommand({
    command: launchCommand,
    shellPath: 'powershell.exe',
    orcaBuiltLine: true,
    platform: 'win32'
  })
  expect(staged.failure).toBeUndefined()
  worker.writeLine(staged.command)
  worker.writeLine('exit $LASTEXITCODE')
}

describe('doubao env-carrier plan contract (no processes)', () => {
  it('launches the production adapter with the task verbatim in the environment, never on the line', () => {
    const caseDir = newCaseDir('plan-contract')
    const fixture = installFixture(caseDir, 'fake-doubao-cli.mjs')
    const plan = doubaoPlan({ prompt: VERBATIM_TASK, override: `node "${fixture}"` })
    expect(plan).not.toBeNull()
    // The production adapter is the launch command (fixed-length line), not the raw CLI.
    expect(plan?.launchCommand.startsWith('node ')).toBe(true)
    expect(plan?.launchCommand).toContain('doubao-worker-adapter.mjs')
    expect(plan?.launchCommand).toContain('Remove-Item Env:ORCA_DOUBAO_PREFILL')
    // Prompt rides the environment byte-for-byte — including the leading and trailing spaces.
    expect(plan?.env?.ORCA_DOUBAO_PREFILL).toBe(VERBATIM_TASK)
    // The user's configured command rides its own env var for the adapter to spawn, together
    // with the shell it was written for so the adapter does not re-parse it as cmd.exe.
    expect(plan?.env?.ORCA_DOUBAO_CLI).toBe(`node "${fixture}"`)
    expect(plan?.env?.ORCA_DOUBAO_SHELL).toBe('powershell')
    // Prompt bytes never enter the shell command line (no shell concatenation, no re-parsing).
    expect(plan?.launchCommand).not.toContain('run it')
    expect(plan?.launchCommand).not.toContain('任务')
    expect(plan?.launchCommand).not.toContain('\r')
    // Delivered at launch, not typed later as a followup.
    expect(plan?.followupPrompt).toBeNull()
    expect(agentPromptRidesLaunchCommand('doubao')).toBe(true)
    // Fixed-length line: the typed-line budget must not gate on prompt size.
    expect(
      startupLineCarriesPrompt({
        agent: 'doubao',
        withPrompt: plan,
        hostProvesAgentInFront: true
      })
    ).toBe(true)
    void caseDir
  })

  it('carries the shell the configured command was written for', () => {
    const caseDir = newCaseDir('plan-shell')
    const fixture = installFixture(caseDir, 'fake-doubao-cli.mjs')
    const override = `node "${fixture}"`
    const cmdPlan = buildAgentStartupPlan({
      agent: 'doubao',
      prompt: 'task',
      cmdOverrides: { doubao: override },
      platform: 'win32',
      shell: 'cmd',
      workerAdapterModulePath: resolveDoubaoWorkerAdapterModule()
    })
    // The adapter spawns this command itself; cmd.exe and PowerShell quote differently, so the
    // plan must name the shell instead of letting the adapter assume one.
    expect(cmdPlan?.env?.ORCA_DOUBAO_SHELL).toBe('cmd')
    expect(cmdPlan?.env?.ORCA_DOUBAO_CLI).toBe(override)
  })

  it('fails closed when the production adapter cannot be resolved', () => {
    const caseDir = newCaseDir('plan-fail-closed')
    const fixture = installFixture(caseDir, 'fake-doubao-cli.mjs')
    const previous = process.env.ORCA_WORKER_ADAPTER_PATH
    process.env.ORCA_WORKER_ADAPTER_PATH = join(caseDir, 'no', 'such', 'adapter.mjs')
    try {
      const plan = doubaoPlan({ prompt: VERBATIM_TASK, override: `node "${fixture}"` })
      // No adapter → no plan: a raw launch would silently ignore the carrier env.
      expect(plan).toBeNull()
      // Renderer simulation: no caller-supplied path, no filesystem access — fail closed too.
      expect(
        buildAgentStartupPlan({
          agent: 'doubao',
          prompt: VERBATIM_TASK,
          cmdOverrides: { doubao: `node "${fixture}"` },
          platform: 'win32'
        })
      ).toBeNull()
      // Draft plans enforce the same rule (no silent raw-launch drops).
      expect(
        buildAgentDraftLaunchPlan({
          agent: 'doubao',
          draft: VERBATIM_TASK,
          cmdOverrides: { doubao: `node "${fixture}"` },
          platform: 'win32'
        })
      ).toBeNull()
    } finally {
      if (previous === undefined) {
        delete process.env.ORCA_WORKER_ADAPTER_PATH
      } else {
        process.env.ORCA_WORKER_ADAPTER_PATH = previous
      }
    }
  })

  it('refuses an env-carrier draft through the adapter so the text is not submitted', () => {
    const caseDir = newCaseDir('plan-draft-bridge')
    const fixture = installFixture(caseDir, 'fake-doubao-cli.mjs')
    const adapterPath = resolveDoubaoWorkerAdapterModule()
    expect(adapterPath).not.toBeNull()
    const draftText = `draft ${VERBATIM_TASK}`
    // The worker adapter launches the CLI with `-p -` and feeds ORCA_DOUBAO_PREFILL on stdin,
    // which SUBMITS the text. A draft must stay unsubmitted, so the plan is refused here and
    // the caller falls back to the interactive launch + draftPaste path.
    const plan = buildAgentDraftLaunchPlan({
      agent: 'doubao',
      draft: `  ${draftText}\r\n`,
      cmdOverrides: { doubao: `node "${fixture}"` },
      platform: 'win32',
      workerAdapterModulePath: adapterPath
    })
    expect(plan).toBeNull()

    // Control: a non-adapter env-carrier draft still uses its prefill env as before.
    const piPlan = buildAgentDraftLaunchPlan({
      agent: 'pi',
      draft: draftText,
      cmdOverrides: { pi: 'pi' },
      platform: 'win32'
    })
    expect(piPlan).not.toBeNull()
    expect(piPlan?.env?.ORCA_PI_PREFILL).toBe(draftText.trim())
  })

  it('keeps existing agents unchanged and doubao explicit-config-only', () => {
    // Existing agents keep their delivery contracts.
    const piPlan = buildAgentStartupPlan({
      agent: 'pi',
      prompt: 'hello world',
      cmdOverrides: { pi: 'pi' },
      platform: 'win32'
    })
    expect(piPlan?.launchCommand.startsWith('pi ')).toBe(true)
    expect(piPlan?.launchCommand).toContain('hello world')
    expect(piPlan?.env?.ORCA_PI_PREFILL).toBeUndefined()
    expect(TUI_AGENT_CONFIG.pi.draftPromptEnvVar).toBe('ORCA_PI_PREFILL')
    expect(TUI_AGENT_CONFIG.omp.draftPromptEnvVar).toBe('ORCA_OMP_PREFILL')
    const claudePlan = buildAgentStartupPlan({
      agent: 'claude',
      prompt: 'hello world',
      cmdOverrides: { claude: 'claude' },
      platform: 'win32'
    })
    expect(claudePlan?.launchCommand).toContain('--')
    // Doubao: own identity, explicit config only, never auto-picked, no borrowed protocol fields.
    expect(TUI_AGENT_CONFIG.doubao.detectCmd).toBe('doubao')
    expect(TUI_AGENT_CONFIG.doubao.promptInjectionMode).toBe('env-carrier')
    expect(TUI_AGENT_CONFIG.doubao.draftPromptEnvVar).toBe('ORCA_DOUBAO_PREFILL')
    expect(TUI_AGENT_CONFIG.doubao.workerAdapter).toEqual({
      cliEnvVar: 'ORCA_DOUBAO_CLI',
      shellEnvVar: 'ORCA_DOUBAO_SHELL',
      adapterModule: 'doubao-worker-adapter.mjs'
    })
    expect(TUI_AGENT_CONFIG.doubao.draftPromptFlag).toBeUndefined()
    expect(TUI_AGENT_CONFIG.doubao.preflightTrust).toBeUndefined()
    expect(TUI_AGENT_CONFIG.doubao.draftPasteReadySignal).toBeUndefined()
    expect(TUI_AGENT_CONFIG.doubao.argvPromptSeparator).toBeUndefined()
    expect(TUI_AGENT_AUTO_PICK_ORDER).not.toContain('doubao')
    // Worker-start selector: canonical id resolves directly; basename matching requires a
    // single-token override (a wrapper like `node x.mjs` cannot attest the CLI grammar).
    expect(resolveConfiguredWorkerAgent('doubao', { doubao: 'node x.mjs' }, 'win32')).toBe('doubao')
    expect(
      resolveConfiguredWorkerAgent('fake doubao', { doubao: '"C:\\fake dir\\fake doubao.exe"' }, 'win32')
    ).toBe('doubao')
    expect(resolveConfiguredWorkerAgent('x', { doubao: 'node x.mjs' }, 'win32')).toBeUndefined()
    // Empty prompt: bare launch, no carrier fragment, no adapter.
    const emptyPlan = buildAgentStartupPlan({
      agent: 'doubao',
      prompt: '',
      cmdOverrides: { doubao: 'node x.mjs' },
      platform: 'win32',
      allowEmptyPromptLaunch: true
    })
    expect(emptyPlan?.launchCommand).toBe('node x.mjs')
    expect(emptyPlan?.env?.ORCA_DOUBAO_PREFILL).toBeUndefined()
    expect(emptyPlan?.env?.ORCA_DOUBAO_CLI).toBeUndefined()
  })
})

describe('doubao env-carrier worker dispatch (real PS 5.1 + production adapter + fake CLI)', () => {
  // The ONLY real-process suite in this file. The gate runs here — lazily, once — and every
  // test below skips with the recorded reason if this machine cannot prove the query/kill
  // round-trip. Gate failure is a recorded skip, never a pass and never a silent hang.
  let GATE: ProcessQuerySelfCheck
  beforeAll(async () => {
    GATE = await processQueryGate()
  })
  const realTest = (name: string, fn: () => Promise<void> | void, timeout?: number) =>
    it(name, async (ctx: TestContext) => {
      ctx.skip(!GATE.ok, GATE.ok ? undefined : `SKIPPED: ${GATE.reason}`)
      await fn()
    }, timeout)

  realTest('delivers the task byte-exact through PowerShell 5.1 typed staging into the adapter stdin', async () => {
    const caseDir = newCaseDir('dispatch-ok')
    const fixture = installFixture(caseDir, 'fake doubao launcher.mjs')
    const plan = doubaoPlan({ prompt: VERBATIM_TASK, override: `node "${fixture}"` })
    const recordDir = newRecordDir(caseDir)
    const runToken = 'run-dispatch-ok'
    const worker = launchTypedWorker({
      caseDir,
      recordDir,
      env: { ...plan!.env, DOUBAO_FIXTURE_DIR: recordDir, DOUBAO_FIXTURE_SESSION: 'run-ok', DOUBAO_TEST_RUN_TOKEN: runToken },
      runToken
    })
    try {
      typeStartupAndExit(worker, plan!.launchCommand)
      await awaitReady(worker)
      // Spawn milestone (markSpawned) is wired automatically by launchWorkerProcess on the
      // child 'spawn' event: from here a lost receipt can no longer settle a dispose.
      const exit = await awaitExit(worker)
      expect(exitCodeOf(exit)).toBe(0)
      // Explicit readiness, real-protocol argv, verbatim receipt (leading/trailing ws + CRLF).
      expect(worker.stdoutText()).toContain('DOUBAO_WORKER_READY')
      const received = readFileSync(join(recordDir, 'received-task.txt'))
      expect(received.equals(Buffer.from(VERBATIM_TASK, 'utf8'))).toBe(true)
      const meta = JSON.parse(readFileSync(join(recordDir, 'received-meta.json'), 'utf8'))
      expect(meta.argv.slice(-2)).toEqual(['-p', '-'])
      expect(meta.stdinBytes).toBe(Buffer.byteLength(VERBATIM_TASK, 'utf8'))
      expect(meta.taskEnvPresent).toBe(true)
      const completion = JSON.parse(readFileSync(join(recordDir, 'result.json'), 'utf8'))
      expect(completion.status).toBe('completed')
      // The owned-pid receipt is complete, readable, and stamped with THIS run's token.
      const receipt = readOwnedPidReceipt(recordDir)
      expect(receipt.state).toBe('ok')
      if (receipt.state === 'ok') {
        expect(receipt.adapterPid).not.toBeNull()
        expect(receipt.shellPid).not.toBeNull()
        expect(receipt.fixturePid).not.toBeNull()
        expect(receipt.runToken).toBe(runToken)
        expect(worker.ownedPids().length).toBeGreaterThanOrEqual(3)
      }
    } finally {
      await worker.dispose()
    }
  }, 60_000)

  realTest('spawns the user-configured command with a quoted exe head through the adapter shell', async () => {
    const caseDir = newCaseDir('dispatch-quoted-exe')
    const fixture = installFixture(caseDir, 'fake doubao launcher.mjs')
    // Quoted .exe head with spaces rides ORCA_DOUBAO_CLI verbatim; the adapter's spawn (cmd /c)
    // parses it exactly as the user's own shell would.
    const override = `"${process.execPath}" "${fixture}"`
    const plan = doubaoPlan({ prompt: VERBATIM_TASK, override })
    expect(plan?.env?.ORCA_DOUBAO_CLI).toBe(override)
    const recordDir = newRecordDir(caseDir)
    const runToken = 'run-exe'
    const worker = launchTypedWorker({
      caseDir,
      recordDir,
      env: { ...plan!.env, DOUBAO_FIXTURE_DIR: recordDir, DOUBAO_FIXTURE_SESSION: 'run-exe', DOUBAO_TEST_RUN_TOKEN: runToken },
      runToken
    })
    try {
      typeStartupAndExit(worker, plan!.launchCommand)
      await awaitReady(worker)
      const exit = await awaitExit(worker)
      expect(exitCodeOf(exit)).toBe(0)
      const received = readFileSync(join(recordDir, 'received-task.txt'))
      expect(received.equals(Buffer.from(VERBATIM_TASK, 'utf8'))).toBe(true)
    } finally {
      await worker.dispose()
    }
  }, 60_000)

  realTest('surfaces visible failure (failure marker + failed result, nonzero exit)', async () => {
    const caseDir = newCaseDir('dispatch-fail')
    const fixture = installFixture(caseDir, 'fake-doubao-cli.mjs')
    const plan = doubaoPlan({
      prompt: VERBATIM_TASK,
      override: `node "${fixture}" --mode fail`
    })
    const recordDir = newRecordDir(caseDir)
    const runToken = 'run-fail'
    const worker = launchTypedWorker({
      caseDir,
      recordDir,
      env: { ...plan!.env, DOUBAO_FIXTURE_DIR: recordDir, DOUBAO_FIXTURE_SESSION: 'run-fail', DOUBAO_TEST_RUN_TOKEN: runToken },
      runToken
    })
    try {
      typeStartupAndExit(worker, plan!.launchCommand)
      await awaitReady(worker)
      const exit = await awaitExit(worker)
      expect(worker.stderrText()).toContain('DOUBAO_WORKER_FAILED')
      const completion = JSON.parse(readFileSync(join(recordDir, 'result.json'), 'utf8'))
      expect(completion.status).toBe('failed')
      expect(exitCodeOf(exit)).toBe(3)
    } finally {
      await worker.dispose()
    }
  }, 60_000)

  realTest('timeout watchdog kills only the test worker tree and verifies every owned pid is gone', async () => {
    const caseDir = newCaseDir('dispatch-timeout')
    const fixture = installFixture(caseDir, 'fake-doubao-cli.mjs')
    const plan = doubaoPlan({
      prompt: VERBATIM_TASK,
      override: `node "${fixture}" --mode hang`
    })
    const recordDir = newRecordDir(caseDir)
    const runToken = 'run-timeout'
    const worker = launchTypedWorker({
      caseDir,
      recordDir,
      env: { ...plan!.env, DOUBAO_FIXTURE_DIR: recordDir, DOUBAO_FIXTURE_SESSION: 'run-timeout', DOUBAO_TEST_RUN_TOKEN: runToken },
      runToken
    })
    try {
      typeStartupAndExit(worker, plan!.launchCommand)
      await awaitReady(worker)
      // Watchdog: kill after the budget, then reap the FULL owned subtree
      // (root PS + adapter + its shell + fixture, all pids they self-recorded).
      await new Promise((resolveWatch) => setTimeout(resolveWatch, 1_500))
      await worker.dispose()
      // Dispose settled: every named pid verified absent. Additionally prove the run never
      // completed and the tree stayed alive until the watchdog.
      const receipt = readOwnedPidReceipt(recordDir)
      expect(receipt.state).toBe('ok')
      if (receipt.state === 'ok') {
        expect(receipt.runToken).toBe(runToken)
      }
      expect(readFileSync(join(recordDir, 'adapter-pid.json'), 'utf8')).toContain('adapterPid')
      expect(worker.stdoutText()).toContain('DOUBAO_WORKER_READY')
    } finally {
      await worker.dispose()
    }
    expect(mkCompletionAbsent(recordDir)).toBe(true)
  }, 60_000)

  realTest('cancel kills only the test worker tree mid-run, proven by verified absence', async () => {
    const caseDir = newCaseDir('dispatch-cancel')
    const fixture = installFixture(caseDir, 'fake-doubao-cli.mjs')
    const plan = doubaoPlan({
      prompt: VERBATIM_TASK,
      override: `node "${fixture}" --mode hang`
    })
    const recordDir = newRecordDir(caseDir)
    const runToken = 'run-cancel'
    const worker = launchTypedWorker({
      caseDir,
      recordDir,
      env: { ...plan!.env, DOUBAO_FIXTURE_DIR: recordDir, DOUBAO_FIXTURE_SESSION: 'run-cancel', DOUBAO_TEST_RUN_TOKEN: runToken },
      runToken
    })
    try {
      typeStartupAndExit(worker, plan!.launchCommand)
      await awaitReady(worker)
      // Cancel = reap; the proof is that every recorded pid is verified absent and nothing
      // completed — not a boolean flag.
      await worker.dispose()
      expect(mkCompletionAbsent(recordDir)).toBe(true)
    } finally {
      await worker.dispose()
    }
  }, 60_000)

  realTest('continues latest with documented argv and preserves exact stdin bytes', async () => {
    const caseDir = newCaseDir('continue-latest')
    const fixture = installFixture(caseDir, 'fake-doubao-cli.mjs')
    // The user-configured command may include Doubao's documented -c flag. The production adapter
    // appends the pipe-prompt protocol, while this test-only env selects fixture validation only.
    const plan = doubaoPlan({ prompt: VERBATIM_TASK, override: `node "${fixture}" -c` })
    const recordDir = newRecordDir(caseDir)
    const runToken = 'run-continue-latest'
    const worker = launchTypedWorker({
      caseDir,
      recordDir,
      env: {
        ...plan!.env,
        DOUBAO_FIXTURE_CONTINUE_LATEST: '1',
        DOUBAO_FIXTURE_DIR: recordDir,
        DOUBAO_FIXTURE_SESSION: 'sess-latest',
        DOUBAO_TEST_RUN_TOKEN: runToken
      },
      runToken
    })
    try {
      typeStartupAndExit(worker, plan!.launchCommand)
      await awaitReady(worker)
      const exit = await awaitExit(worker)
      expect(exitCodeOf(exit)).toBe(0)
      expect(readFileSync(join(recordDir, 'received-task.txt'))).toEqual(Buffer.from(VERBATIM_TASK))
      const meta = JSON.parse(readFileSync(join(recordDir, 'received-meta.json'), 'utf8'))
      expect(meta.argv).toEqual(['-c', '-p', '-'])
      expect(meta.stdinBytes).toBe(Buffer.byteLength(VERBATIM_TASK, 'utf8'))
      expect(meta.taskStdinPresent).toBe(true)
      expect(JSON.parse(readFileSync(join(recordDir, 'result.json'), 'utf8'))).toMatchObject({
        status: 'completed',
        sessionId: 'sess-latest'
      })
    } finally {
      await worker.dispose()
    }
  }, 60_000)

  realTest('resumes with documented argv and preserves exact stdin bytes in both launches', async () => {
    const caseDir = newCaseDir('resume')
    const fixture = installFixture(caseDir, 'fake-doubao-cli.mjs')
    const plan = doubaoPlan({ prompt: VERBATIM_TASK, override: `node "${fixture}"` })
    const runOnce = async (label: string, sessionId?: string) => {
      const recordDir = newRecordDir(caseDir, label)
      const runToken = `run-resume-${label}`
      const worker = launchTypedWorker({
        caseDir,
        recordDir,
        env: {
          ...plan!.env,
          TEMP: recordDir,
          TMP: recordDir,
          TMPDIR: recordDir,
          ORCA_TERMINAL_HANDLE: `term_resume_${label}`,
          ORCA_PANE_KEY: `tab_resume:leaf_${label}`,
          ORCA_ORCHESTRATION_DISPATCH_ID: `ctx_resume_${label}`,
          ...(sessionId ? { ORCA_DOUBAO_RESUME_SESSION_ID: sessionId } : {}),
          DOUBAO_FIXTURE_DIR: recordDir,
          DOUBAO_FIXTURE_SESSION: 'sess-7',
          DOUBAO_TEST_RUN_TOKEN: runToken
        },
        runToken
      })
      try {
        typeStartupAndExit(worker, plan!.launchCommand)
        await awaitReady(worker)
        const exit = await awaitExit(worker)
        expect(exitCodeOf(exit)).toBe(0)
        expect(readFileSync(join(recordDir, 'received-task.txt'))).toEqual(Buffer.from(VERBATIM_TASK))
        const meta = JSON.parse(readFileSync(join(recordDir, 'received-meta.json'), 'utf8'))
        const sessionDir = join(recordDir, 'orca-doubao-adapter-session')
        const index = JSON.parse(readFileSync(join(
          sessionDir,
          `${Buffer.from(`term_resume_${label}`).toString('base64url')}.json`
        ), 'utf8')) as { nonce: string }
        const receipt = JSON.parse(readFileSync(join(sessionDir, `${index.nonce}.json`), 'utf8'))
        expect(receipt.nonce).toBe(index.nonce)
        return { meta, receipt }
      } finally {
        await worker.dispose()
      }
    }
    const first = await runOnce('1')
    expect(first.meta.argv).toEqual(['-p', '-'])
    expect(first.receipt.sessionId).toBe('sess-7')
    const second = await runOnce('2', first.receipt.sessionId)
    expect(second.meta.argv).toEqual(['--resume', 'sess-7', '-p', '-'])
    expect(second.receipt.sessionId).toBe('sess-7')
  }, 90_000)

  realTest('adapter fails closed without a prompt or a CLI command and never spawns', async () => {
    const caseDir = newCaseDir('adapter-fail-closed')
    const runAdapter = async (env: Record<string, string>): Promise<{ exit: Awaited<ReturnType<typeof awaitExit>>; stderr: string }> => {
      const worker = launchWorkerProcess({
        command: [process.execPath, ADAPTER_SOURCE],
        env,
        cwd: caseDir,
        recordDir: newRecordDir(caseDir)
      })
      try {
        const exit = await awaitExit(worker, 15_000)
        return { exit, stderr: worker.stderrText() }
      } finally {
        await worker.dispose()
      }
    }
    // Missing prompt env: explicit refusal, exit 2, no process tree created.
    const noPrompt = await runAdapter({ ORCA_DOUBAO_CLI: 'doubao' })
    expect(exitCodeOf(noPrompt.exit)).toBe(2)
    expect(noPrompt.stderr).toContain('ORCA_DOUBAO_PREFILL')
    // Missing CLI env: same refusal.
    const noCli = await runAdapter({ ORCA_DOUBAO_PREFILL: 'task' })
    expect(exitCodeOf(noCli.exit)).toBe(2)
    expect(noCli.stderr).toContain('ORCA_DOUBAO_CLI')
  }, 45_000)

  realTest('adapter surfaces launch failure for a nonexistent configured CLI (nonzero exit, visible error, no receipts)', async () => {
    const caseDir = newCaseDir('adapter-spawn-error')
    const recordDir = newRecordDir(caseDir)
    const worker = launchWorkerProcess({
      command: [process.execPath, ADAPTER_SOURCE],
      env: {
        ORCA_DOUBAO_PREFILL: 'task text',
        ORCA_DOUBAO_CLI: `"${join(caseDir, 'no such dir', 'nope.exe')}"`,
        DOUBAO_FIXTURE_DIR: recordDir
      },
      cwd: caseDir,
      recordDir
    })
    try {
      const exit = await awaitExit(worker, 15_000)
      // The shell mediates the launch (adapter uses shell:true to keep the user's command
      // semantics), so a missing executable surfaces as a shell error on stderr and a nonzero
      // shell exit — either the adapter's own spawn-error message or the shell's complaint.
      const stderr = worker.stderrText()
      const visibleError =
        stderr.includes('failed to start ORCA_DOUBAO_CLI') ||
        stderr.toLowerCase().includes('cannot find') ||
        stderr.toLowerCase().includes('is not recognized')
      expect(visibleError).toBe(true)
      expect(typeof exitCodeOf(exit)).toBe('number')
      expect(exitCodeOf(exit)).not.toBe(0)
      // The adapter recorded itself (receipt state ok, adapterPid set) but nothing
      // self-recorded a fixture pid: no child-pids.json exists.
      const receipt = readOwnedPidReceipt(recordDir)
      expect(receipt.state).toBe('ok')
      if (receipt.state === 'ok') {
        expect(receipt.adapterPid).not.toBeNull()
        expect(receipt.fixturePid).toBeNull()
      }
    } finally {
      await worker.dispose()
    }
  }, 45_000)

  realTest('runBounded kills its utility on the deadline and the utility is verified absent', async () => {
    // The old harness resolved the timeout WITHOUT terminating the spawned tasklist/taskkill —
    // an orphaned utility with a comment claiming otherwise. This is its regression proof.
    const result = await runBounded({
      command: [process.execPath, '-e', 'setInterval(() => {}, 60_000)'],
      budgetMs: 500
    })
    expect(result.kind).toBe('error')
    if (result.kind !== 'error') {
      return
    }
    expect(result.reason).toMatch(/timed out after 500ms; utility terminated/)
    expect(result.pid).not.toBeUndefined()
    // Not assumed dead: the utility pid is re-queried to an explicit absent verdict.
    const query = createRealProcessQuery()
    const absenceDeadline = Date.now() + 10_000
    for (;;) {
      const verdict = await query.queryPid(result.pid as number)
      if (verdict.state === 'absent') {
        break
      }
      if (verdict.state === 'unknown') {
        throw new Error(`utility absence unverifiable: ${verdict.reason}`)
      }
      if (Date.now() > absenceDeadline) {
        throw new Error('utility still alive after runBounded deadline kill')
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 100))
    }
  }, 30_000)

  realTest('a real probe round-trip records alive, killed, then absent — the gate evidence itself', async () => {
    const query = createRealProcessQuery()
    const probe = spawn(process.execPath, ['-e', 'setInterval(() => {}, 1000)'], { stdio: 'ignore' })
    probe.once('error', () => {})
    try {
      expect(probe.pid).not.toBeUndefined()
      await expect(query.queryPid(probe.pid as number)).resolves.toMatchObject({ state: 'alive' })
      await expect(query.killTree(probe.pid as number)).resolves.toEqual({ state: 'killed' })
      // Absence is an explicit verdict; poll briefly for the OS to release the pid.
      let absent = false
      const absenceDeadline = Date.now() + 10_000
      while (!absent && Date.now() < absenceDeadline) {
        const verdict = await query.queryPid(probe.pid as number)
        if (verdict.state === 'absent') {
          absent = true
        } else if (verdict.state === 'unknown') {
          throw new Error(`probe absence unverifiable: ${verdict.reason}`)
        } else {
          await new Promise((resolveWait) => setTimeout(resolveWait, 100))
        }
      }
      expect(absent).toBe(true)
    } finally {
      if (probe.exitCode === null && !probe.killed) {
        probe.kill()
      }
    }
  }, 30_000)
})

/** result.json must not exist — the run never completed. */
function mkCompletionAbsent(recordDir: string): boolean {
  let completed = false
  try {
    readFileSync(join(recordDir, 'result.json'), 'utf8')
    completed = true
  } catch {
    completed = false
  }
  return !completed
}

//
// ===== PURE fault-injection suite — NO real processes, NO real queries, NO gate =====
// Every process boundary below is injected or faked. Nothing in this describe spawns anything;
// it proves the harness safety semantics (three-state verdicts, ownership checks, milestones,
// token identity, bounded self-check contract) at the runner/parser boundary, not by mocking
// whole ProcessQuery objects over real spawns.
//

/** In-memory worker double for awaitReady/awaitExit semantics — no spawn of any kind. */
function fakeWorker(state: { text?: string; exit?: ExitInfo | { spawnError: string } | null }): WorkerProcess {
  const mutable = { text: state.text ?? '', exit: state.exit ?? null }
  return {
    pid: undefined,
    writeLine: () => {},
    stdoutText: () => mutable.text,
    stderrText: () => '',
    settledExit: () => mutable.exit,
    exited: Promise.resolve({ code: 0, signal: null }),
    ownedPids: () => [],
    dispose: async () => {}
  }
}

type QuerySpy = ProcessQuery & { kills: number[]; killTreeCalls: number }

// Instance identity default: an alive verdict implies the recorded instance (creation 1000ms)
// UNLESS the test overrides instances() — kills therefore FAIL CLOSED by default, exactly like
// the real boundary: no reference identity, no kill authority.
const LAUNCH_FINGERPRINT = 1_000
function spyingQuery(args: {
  verdicts: (pid: number) => PidVerdict
  instances?: (pid: number) => InstanceVerdict
  kill?: (pid: number) => KillResult
}): QuerySpy {
  const spy: QuerySpy = {
    kills: [],
    killTreeCalls: 0,
    queryPid: async (pid: number) => args.verdicts(pid),
    queryInstance: async (pid: number) => {
      if (args.instances !== undefined) {
        return args.instances(pid)
      }
      const verdict = args.verdicts(pid)
      if (verdict.state === 'alive') {
        return {
          state: 'alive',
          instance: { image: verdict.image ?? 'node.exe', creationTimeMs: LAUNCH_FINGERPRINT }
        }
      }
      return verdict.state === 'absent'
        ? ({ state: 'absent' } as InstanceVerdict)
        : ({ state: 'unknown', reason: 'no instance query configured' } as InstanceVerdict)
    },
    killTree: async (pid: number) => {
      spy.kills.push(pid)
      spy.killTreeCalls += 1
      return args.kill !== undefined ? args.kill(pid) : ({ state: 'killed' } as KillResult)
    }
  }
  return spy
}

describe('lifecycle harness fault injection (pure — no real processes)', () => {
  it('parseTasklistVerdict: alive/absent/unknown split, never folding unparseable into absent', () => {
    // A real matching row → alive, with the image name for ownership checks.
    expect(parseTasklistVerdict('"node.exe","1234","Console","1","10,000 K"\r\n', 1234)).toEqual({
      state: 'alive',
      image: 'node.exe'
    })
    // The documented no-match outputs (English INFO / Chinese 信息) → absent.
    expect(parseTasklistVerdict('INFO: No tasks are running which match the specified criteria.\r\n', 1234)).toEqual({
      state: 'absent'
    })
    expect(parseTasklistVerdict('信息: 没有运行的任务匹配指定的标准。\r\n', 1234)).toEqual({ state: 'absent' })
    // Everything else exit-0 is unknown, never absent:
    expect(parseTasklistVerdict('', 1234).state).toBe('unknown')
    expect(parseTasklistVerdict('', 1234)).toMatchObject({ reason: /empty output/ })
    expect(parseTasklistVerdict('garbage line no quotes', 1234)).toMatchObject({
      state: 'unknown',
      reason: /unparseable/
    })
    expect(parseTasklistVerdict('"other.exe","9999","Console","1","1 K"', 1234)).toMatchObject({
      state: 'unknown',
      reason: /none matched pid/
    })
  })

  it('parseInstanceOutput: FILETIME instance identity / ABSENT / unparseable split', () => {
    // FILETIME 133_800_000_000_000_000 ticks → epoch ms (1601-based conversion).
    const ft = 133_800_000_000_000_000
    expect(parseInstanceOutput(`FT=${ft}\nIMG=node.exe\nCL=node app.js\n`, 1234)).toEqual({
      state: 'alive',
      instance: { image: 'node.exe', creationTimeMs: (ft - 11_644_473_600_000) / 10_000, commandLine: 'node app.js' }
    })
    expect(parseInstanceOutput('ABSENT\n', 1234)).toEqual({ state: 'absent' })
    expect(parseInstanceOutput('', 1234)).toMatchObject({ state: 'unknown', reason: /unparseable/ })
    expect(parseInstanceOutput('FT=garbage\n', 1234)).toMatchObject({ state: 'unknown', reason: /no usable creation time/ })
  })

  it('createRealProcessQuery maps runner outcomes to three-state verdicts via the injectable runner', async () => {
    const rows = (stdout: string, code = 0) => async (runArgs: { command: string[]; budgetMs: number }) => {
      expect(runArgs.command[0]).toBe('tasklist')
      return { kind: 'exit', code, stdout, stderr: '' } as const
    }
    // Exit 0 + proper row → alive (image surfaced for ownership verification).
    await expect(
      createRealProcessQuery(1_000, { run: rows('"node.exe","4242","Console","1","1 K"') }).queryPid(4242)
    ).resolves.toEqual({ state: 'alive', image: 'node.exe' })
    // Exit 0 + empty output → unknown (the old boolean parser folded this into absent).
    await expect(createRealProcessQuery(1_000, { run: rows('') }).queryPid(4242)).resolves.toMatchObject({
      state: 'unknown',
      reason: /empty output/
    })
    // Exit 0 + malformed output → unknown.
    await expect(createRealProcessQuery(1_000, { run: rows('not csv at all') }).queryPid(4242)).resolves.toMatchObject({
      state: 'unknown',
      reason: /unparseable/
    })
    // Exit 0 + INFO no-match → absent.
    await expect(
      createRealProcessQuery(1_000, { run: rows('INFO: No tasks are running which match the specified criteria.') }).queryPid(4242)
    ).resolves.toEqual({ state: 'absent' })
    // Nonzero exit → unknown, not absent.
    await expect(
      createRealProcessQuery(1_000, { run: rows('', 1) }).queryPid(4242)
    ).resolves.toMatchObject({ state: 'unknown', reason: /exited 1/ })
    // Runner-level failure (timeout/spawn error) → unknown.
    await expect(
      createRealProcessQuery(1_000, { run: async () => ({ kind: 'error', reason: 'injected runner failure' }) }).queryPid(4242)
    ).resolves.toEqual({ state: 'unknown', reason: 'injected runner failure' })
    // killTree mapping at the same boundary.
    const killRun = (code: number | null) =>
      createRealProcessQuery(1_000, {
        run: async () => (code === null ? { kind: 'error', reason: 'injected kill failure' } : { kind: 'exit', code, stdout: '', stderr: 'denied' })
      })
    await expect(killRun(0).killTree(4242)).resolves.toEqual({ state: 'killed' })
    await expect(killRun(128).killTree(4242)).resolves.toEqual({ state: 'not-found' })
    await expect(killRun(1).killTree(4242)).resolves.toMatchObject({ state: 'failed', reason: /exited 1/ })
    await expect(killRun(null).killTree(4242)).resolves.toEqual({ state: 'unknown', reason: 'injected kill failure' })
    // queryInstance mapping at the same boundary: exit-0 ABSENT → absent, FT line → instance,
    // anything else → unknown (never a kill authority).
    const instanceRun = (stdout: string, code = 0) => async (runArgs: { command: string[]; budgetMs: number }) => {
      expect(runArgs.command[0]).toBe('powershell.exe')
      return { kind: 'exit', code, stdout, stderr: '' } as const
    }
    const ft = 133_800_000_000_000_000
    await expect(
      createRealProcessQuery(1_000, { run: instanceRun(`FT=${ft}\nIMG=node.exe\nCL=x\n`) }).queryInstance(4242)
    ).resolves.toMatchObject({ state: 'alive', instance: { image: 'node.exe' } })
    await expect(createRealProcessQuery(1_000, { run: instanceRun('ABSENT\n') }).queryInstance(4242)).resolves.toEqual({ state: 'absent' })
    await expect(createRealProcessQuery(1_000, { run: instanceRun('junk') }).queryInstance(4242)).resolves.toMatchObject({ state: 'unknown' })
    await expect(
      createRealProcessQuery(1_000, { run: async () => ({ kind: 'error', reason: 'injected runner failure' }) }).queryInstance(4242)
    ).resolves.toMatchObject({ state: 'unknown', reason: /instance query failed/ })
  })

  it('a failing process query is `unknown` and reap refuses to claim success (fail-closed, no blind kill)', async () => {
    const caseDir = newCaseDir('fault-unknown-query')
    const recordDir = newRecordDir(caseDir)
    const spy = spyingQuery({ verdicts: () => ({ state: 'unknown', reason: 'injected tasklist failure' }) })
    const guard = createOwnedTreeGuard({ rootPid: 4242, recordDir, query: spy })
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(false)
    expect(outcome.report.survivors).toEqual([])
    // The pid is listed as unverifiable with the injected reason — not as reaped, not as alive.
    expect(outcome.report.unverified).toEqual([
      { pid: 4242, reason: 'injected tasklist failure' }
    ])
    // Ownership could not be proven → killTree was never called: no blind kill on an unknown pid.
    expect(spy.killTreeCalls).toBe(0)
    // The caller-facing teardown contract: dispose throws rather than passing silently.
    expect(() => assertReapSettled(outcome)).toThrow(/did not verify/)
  })

  it('a failing kill is preserved across bounded attempts and re-reported by dispose', async () => {
    const caseDir = newCaseDir('fault-kill-failure')
    const recordDir = newRecordDir(caseDir)
    let killAttempts = 0
    const killAlwaysFails: ProcessQuery = {
      queryPid: async () => ({ state: 'alive' }) as PidVerdict,
      queryInstance: async () => ({
        state: 'alive',
        instance: { image: 'powershell.exe', creationTimeMs: LAUNCH_FINGERPRINT }
      }),
      killTree: async () => {
        killAttempts += 1
        return { state: 'failed', reason: 'injected taskkill exit 1' } as const
      }
    }
    // The root's spawn-captured instance reference matches: kill authority exists, the kill
    // itself is what fails (the bounded kill-failure retention this test proves).
    const guard = createOwnedTreeGuard({
      rootPid: 5151,
      recordDir,
      query: killAlwaysFails,
      expectedRootImage: 'powershell.exe',
      rootInstance: { image: 'powershell.exe', creationTimeMs: LAUNCH_FINGERPRINT }
    })
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(false)
    expect(outcome.report.survivors).toEqual([5151])
    expect(outcome.report.killResults).toEqual([
      { pid: 5151, state: 'failed', reason: 'injected taskkill exit 1' }
    ])
    // Bounded: exactly MAX_REAP_ATTEMPTS kill rounds, never an infinite loop.
    expect(killAttempts).toBe(3)
    expect(outcome.report.attempts).toBe(3)
    expect(() => assertReapSettled(outcome)).toThrow(/failed kills/)
  })

  it('reap is idempotent once settled: the second dispose reuses the settled outcome', async () => {
    const caseDir = newCaseDir('fault-reentrant')
    const recordDir = newRecordDir(caseDir)
    const spy = spyingQuery({ verdicts: () => ({ state: 'absent' }) as PidVerdict })
    const guard = createOwnedTreeGuard({ rootPid: 6262, recordDir, query: spy })
    const first = await guard.reap(500)
    expect(first.settled).toBe(true)
    expect(first.report.attempts).toBe(1)
    const killsAfterFirst = spy.killTreeCalls
    const second = await guard.reap(500)
    // Same settled report object, zero extra kills: re-entrant dispose cannot double-kill.
    expect(second).toBe(first)
    expect(spy.killTreeCalls).toBe(killsAfterFirst)
    await expect(guard.reap(500)).resolves.toBe(first)
  })

  it('a corrupt pid receipt keeps the tree unverified even when the root is dead', async () => {
    const caseDir = newCaseDir('fault-receipt-corrupt')
    const recordDir = newRecordDir(caseDir)
    // The fixture (or something) wrote a receipt we cannot parse: the tree DID launch and the
    // child pids are lost. Killing the root alone must not settle the outcome.
    writeFileSync(join(recordDir, 'child-pids.json'), '{ not json at all')
    const spy = spyingQuery({ verdicts: () => ({ state: 'absent' }) as PidVerdict })
    const guard = createOwnedTreeGuard({ rootPid: 7373, recordDir, query: spy })
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(false)
    expect(outcome.report.receiptState).toBe('error')
    expect(outcome.report.receiptReason).toMatch(/child-pids\.json unreadable/)
    expect(() => assertReapSettled(outcome)).toThrow(/receipt error/)
    // Sanity: the readable-receipt reader agrees it is an error, not "no processes".
    expect(readOwnedPidReceipt(recordDir).state).toBe('error')
    // The corrupt receipt's pids were never named: only the root was ever queried/killed.
    expect(spy.kills).not.toContain(0)
  })

  it('before the launch milestone, a missing receipt with an absent root settles transparently', async () => {
    const caseDir = newCaseDir('fault-receipt-unread')
    const recordDir = newRecordDir(caseDir)
    const spy = spyingQuery({ verdicts: () => ({ state: 'absent' }) as PidVerdict })
    const guard = createOwnedTreeGuard({ rootPid: 8484, recordDir, query: spy })
    const outcome = await guard.reap(500)
    // Nothing self-recording ever announced, every named pid (just the root) is verified absent:
    // this may settle, and the report says exactly how much was named.
    expect(outcome.settled).toBe(true)
    expect(outcome.report.receiptState).toBe('unread')
    expect(outcome.report.receiptReason).toMatch(/not launched|no pid receipt/)
    expect(outcome.report.survivors).toEqual([])
    expect(outcome.report.unverified).toEqual([])
  })

  it('after markSpawned, a missing receipt can NO LONGER settle: spawned tree with lost receipt evidence', async () => {
    const caseDir = newCaseDir('fault-milestone-lost-receipt')
    const recordDir = newRecordDir(caseDir)
    const spy = spyingQuery({ verdicts: () => ({ state: 'absent' }) as PidVerdict })
    const guard = createOwnedTreeGuard({ rootPid: 9595, recordDir, query: spy })
    // The SPAWN milestone is proven (the process was actually created): from here "no receipt"
    // means the receipt was lost, not that nothing was launched. The root exiting does NOT
    // prove its descendants exited — a ready-before-spawn distinction would wrongly settle.
    guard.markSpawned()
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(false)
    expect(outcome.report.receiptState).toBe('unread')
    expect(outcome.report.receiptReason).toMatch(/spawn milestone|spawned tree/)
    expect(() => assertReapSettled(outcome)).toThrow(/receipt unread/)
    // An absent root is skipped, not blind-killed (it may be a reused pid).
    expect(spy.killTreeCalls).toBe(0)
  })

  it('receipt hooks never enabled (receiptExpected:false): unread receipt with verified-absent root settles', async () => {
    const caseDir = newCaseDir('fault-no-receipt-hooks')
    const recordDir = newRecordDir(caseDir)
    const spy = spyingQuery({ verdicts: () => ({ state: 'absent' }) as PidVerdict })
    // launchWorkerProcess derives receiptExpected from env.DOUBAO_FIXTURE_DIR; direct-guard
    // equivalent: the environment never had receipt hooks, so no receipt can ever exist.
    const guard = createOwnedTreeGuard({ rootPid: 3636, recordDir, query: spy, receiptExpected: false })
    guard.markSpawned()
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(true)
    expect(outcome.report.receiptState).toBe('unread')
    expect(outcome.report.survivors).toEqual([])
  })

  it('receipt hooks on, spawned, root absent, receipt missing: NEVER settles (fail-closed spawn fact)', async () => {
    const caseDir = newCaseDir('fault-spawned-no-receipt-hooks-on')
    const recordDir = newRecordDir(caseDir)
    const spy = spyingQuery({ verdicts: () => ({ state: 'absent' }) as PidVerdict })
    const guard = createOwnedTreeGuard({ rootPid: 2727, recordDir, query: spy, receiptExpected: true })
    guard.markSpawned()
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(false)
    expect(outcome.report.receiptReason).toMatch(/spawn milestone|spawned tree/)
    expect(() => assertReapSettled(outcome)).toThrow()
  })

  it('a receipt stamped with another run token is stale: pids unnamed, unkilled, reap unsettled', async () => {
    const caseDir = newCaseDir('fault-token-mismatch')
    const recordDir = newRecordDir(caseDir)
    // A previous run's receipt in a reused recordDir (resume / rerun scenario).
    writeFileSync(join(recordDir, 'adapter-pid.json'), JSON.stringify({ adapterPid: 9999, shellPid: 9500, runToken: 'run-OLD' }))
    writeFileSync(join(recordDir, 'child-pids.json'), JSON.stringify({ pid: 9998, ppid: 9500, runToken: 'run-OLD' }))
    const spy = spyingQuery({ verdicts: () => ({ state: 'absent' }) as PidVerdict })
    const guard = createOwnedTreeGuard({ rootPid: 4242, recordDir, query: spy, runToken: 'run-NEW' })
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(false)
    expect(outcome.report.receiptState).toBe('error')
    expect(outcome.report.receiptReason).toMatch(/run token mismatch/)
    // The stale pids are NEVER named or killed — only this run's own root would be.
    expect(spy.kills).toEqual([])
    expect(guard.ownedPids()).toEqual([4242])
    expect(() => assertReapSettled(outcome)).toThrow(/receipt error/)
  })

  it('a receipt missing the run token while one is expected is an error, not "no processes"', async () => {
    const caseDir = newCaseDir('fault-token-missing')
    const recordDir = newRecordDir(caseDir)
    writeFileSync(join(recordDir, 'adapter-pid.json'), JSON.stringify({ adapterPid: 9999 }))
    const spy = spyingQuery({ verdicts: () => ({ state: 'absent' }) as PidVerdict })
    const guard = createOwnedTreeGuard({ rootPid: 4242, recordDir, query: spy, runToken: 'run-NEW' })
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(false)
    expect(outcome.report.receiptState).toBe('error')
    expect(outcome.report.receiptReason).toMatch(/missing the run token/)
    expect(guard.ownedPids()).toEqual([4242])
    expect(spy.kills).toEqual([])
  })

  it('a matching run token + matching launch fingerprints names the receipt pids and kills them (proven ownership path)', async () => {
    const caseDir = newCaseDir('fault-token-match')
    const recordDir = newRecordDir(caseDir)
    const killed = new Set<number>()
    writeFileSync(
      join(recordDir, 'adapter-pid.json'),
      JSON.stringify({ adapterPid: 9999, shellPid: 9500, runToken: 'run-MINE', fingerprints: { 9999: LAUNCH_FINGERPRINT, 9500: LAUNCH_FINGERPRINT, 9998: LAUNCH_FINGERPRINT } })
    )
    writeFileSync(join(recordDir, 'child-pids.json'), JSON.stringify({ pid: 9998, ppid: 9500, runToken: 'run-MINE' }))
    // node/cmd images are exactly what the adapter/fixture trees produce; killTree actually
    // terminates (mirrors taskkill), so the post-kill absence polls see the tree gone.
    const spy = spyingQuery({
      verdicts: (pid: number) =>
        killed.has(pid) || pid === 4242
          ? ({ state: 'absent' } as PidVerdict)
          : ({ state: 'alive', image: 'node.exe' } as PidVerdict),
      kill: (pid: number) => {
        killed.add(pid)
        return { state: 'killed' } as KillResult
      }
    })
    const guard = createOwnedTreeGuard({ rootPid: 4242, recordDir, query: spy, runToken: 'run-MINE' })
    const outcome = await guard.reap(500)
    // All receipt pids were killed and (per the injected query) verified absent → settles.
    expect(outcome.settled).toBe(true)
    expect(outcome.report.receiptState).toBe('ok')
    expect(spy.kills.sort()).toEqual([9500, 9998, 9999].sort())
    expect(guard.ownedPids().sort()).toEqual([4242, 9500, 9998, 9999].sort())
  })

  it('a pid reused by a SAME-NAME different instance is NOT killed: creation-time identity mismatch, kills 0', async () => {
    const caseDir = newCaseDir('fault-pid-reuse-instance')
    const recordDir = newRecordDir(caseDir)
    // The receipt says pid 9998 was ours (creation 1000ms), token matches — but the process
    // NOW at 9998 was created at 2000ms: the old one exited and a new node.exe took the pid.
    writeFileSync(
      join(recordDir, 'adapter-pid.json'),
      JSON.stringify({ adapterPid: 9999, shellPid: null, runToken: 'run-MINE', fingerprints: { 9999: LAUNCH_FINGERPRINT, 9998: LAUNCH_FINGERPRINT } })
    )
    writeFileSync(join(recordDir, 'child-pids.json'), JSON.stringify({ pid: 9998, ppid: null, runToken: 'run-MINE' }))
    const spy = spyingQuery({
      verdicts: (pid: number) => (pid === 9999 ? ({ state: 'absent' } as PidVerdict) : ({ state: 'alive', image: 'node.exe' } as PidVerdict)),
      instances: () => ({ state: 'alive', instance: { image: 'node.exe', creationTimeMs: 2_000 } } as InstanceVerdict)
    })
    const guard = createOwnedTreeGuard({ rootPid: undefined, recordDir, query: spy, runToken: 'run-MINE' })
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(false)
    // THE decisive negative: correct token, correct image, correct pids — and still zero kills.
    expect(spy.kills).toEqual([])
    expect(spy.killTreeCalls).toBe(0)
    expect(outcome.report.unverified).toEqual([
      { pid: 9998, reason: expect.stringMatching(/instance identity mismatch/) }
    ])
    expect(outcome.report.survivors).toEqual([9998])
    expect(() => assertReapSettled(outcome)).toThrow(/instance identity mismatch/)
  })

  it('a receipt pid with NO launch fingerprint has no kill authority: unknown identity, kills 0; tree-kill side effect closes it', async () => {
    const caseDir = newCaseDir('fault-missing-identity')
    const recordDir = newRecordDir(caseDir)
    writeFileSync(
      join(recordDir, 'adapter-pid.json'),
      JSON.stringify({ adapterPid: 9999, shellPid: 9500, runToken: 'run-MINE', fingerprints: { 9999: LAUNCH_FINGERPRINT, 9500: LAUNCH_FINGERPRINT } })
    )
    // The fixture pid has no fingerprint (adapter fingerprint capture failed for it in this
    // scenario): identity can NEVER be proven for it directly.
    writeFileSync(join(recordDir, 'child-pids.json'), JSON.stringify({ pid: 9998, ppid: 9500, runToken: 'run-MINE' }))
    // Stateful query: every verified kill terminates its tree (taskkill /T semantics), so the
    // fingerprint-less 9998 disappears as a side effect of the 9500 tree kill — the
    // identity-less pid relies on that collateral absence to be verifiably gone.
    const killed = new Set<number>()
    const spy = spyingQuery({
      verdicts: (pid: number) =>
        killed.has(pid) || (killed.has(9500) && pid === 9998)
          ? ({ state: 'absent' } as PidVerdict)
          : ({ state: 'alive', image: 'node.exe' } as PidVerdict),
      kill: (pid: number) => {
        killed.add(pid)
        return { state: 'killed' } as KillResult
      }
    })
    const guard = createOwnedTreeGuard({
      rootPid: 4242,
      recordDir,
      query: spy,
      runToken: 'run-MINE',
      expectedRootImage: 'node.exe',
      rootInstance: { image: 'node.exe', creationTimeMs: LAUNCH_FINGERPRINT }
    })
    const outcome = await guard.reap(500)
    // 9998 was never directly killed (no identity), but it IS gone as a descendant of the
    // verified tree kill of 9500: absence needs no identity, so the reap settles.
    expect(outcome.settled).toBe(true)
    expect(spy.kills.sort()).toEqual([4242, 9500, 9999].sort())
    expect(spy.kills).not.toContain(9998)
  })

  it('a receipt pid with no fingerprint that SURVIVES the tree kill blocks settling (unverified, unkilled)', async () => {
    const caseDir = newCaseDir('fault-missing-identity-survivor')
    const recordDir = newRecordDir(caseDir)
    writeFileSync(
      join(recordDir, 'adapter-pid.json'),
      JSON.stringify({ adapterPid: 9999, shellPid: 9500, runToken: 'run-MINE', fingerprints: { 9999: LAUNCH_FINGERPRINT, 9500: LAUNCH_FINGERPRINT } })
    )
    writeFileSync(join(recordDir, 'child-pids.json'), JSON.stringify({ pid: 9998, ppid: 9500, runToken: 'run-MINE' }))
    const spy = spyingQuery({
      // 9998 refuses to die with its tree: alive forever, no identity reference.
      verdicts: () => ({ state: 'alive', image: 'node.exe' } as PidVerdict)
    })
    const guard = createOwnedTreeGuard({ rootPid: undefined, recordDir, query: spy, runToken: 'run-MINE' })
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(false)
    expect(spy.kills).not.toContain(9998)
    expect(outcome.report.unverified.some((entry) => entry.pid === 9998 && /no instance identity reference/.test(entry.reason))).toBe(true)
    expect(() => assertReapSettled(outcome)).toThrow(/no instance identity reference/)
  })

  it('a ROOT reused by a different instance (creation-time mismatch) is not killed either', async () => {
    const caseDir = newCaseDir('fault-root-instance-mismatch')
    const recordDir = newRecordDir(caseDir)
    const spy = spyingQuery({
      verdicts: () => ({ state: 'alive', image: 'powershell.exe' } as PidVerdict),
      instances: () => ({ state: 'alive', instance: { image: 'powershell.exe', creationTimeMs: 2_000 } } as InstanceVerdict)
    })
    const guard = createOwnedTreeGuard({
      rootPid: 4242,
      recordDir,
      query: spy,
      expectedRootImage: 'powershell.exe',
      rootInstance: { image: 'powershell.exe', creationTimeMs: LAUNCH_FINGERPRINT }
    })
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(false)
    expect(spy.kills).toEqual([])
    expect(outcome.report.unverified[0].reason).toMatch(/instance identity mismatch/)
  })

  it('an alive pid with a foreign image is NOT killed (possible pid reuse) and blocks settling', async () => {
    const caseDir = newCaseDir('fault-foreign-image')
    const recordDir = newRecordDir(caseDir)
    writeFileSync(join(recordDir, 'child-pids.json'), JSON.stringify({ pid: 9998, ppid: 9500, runToken: 'run-MINE' }))
    const spy = spyingQuery({
      verdicts: (pid: number) =>
        pid === 4242 || pid === 9500
          ? ({ state: 'absent' } as PidVerdict)
          : ({ state: 'alive', image: 'notepad.exe' } as PidVerdict)
    })
    const guard = createOwnedTreeGuard({ rootPid: 4242, recordDir, query: spy, runToken: 'run-MINE' })
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(false)
    expect(outcome.report.survivors).toEqual([9998])
    expect(outcome.report.unverified).toEqual([
      { pid: 9998, reason: expect.stringMatching(/foreign image 'notepad\.exe'/) }
    ])
    // The reused/foreign pid was never killed.
    expect(spy.kills).toEqual([])
    expect(() => assertReapSettled(outcome)).toThrow(/foreign image/)
  })

  it('a root showing a foreign image is not killed either (the root pid can be reused too)', async () => {
    const caseDir = newCaseDir('fault-foreign-root')
    const recordDir = newRecordDir(caseDir)
    const spy = spyingQuery({
      verdicts: () => ({ state: 'alive', image: 'explorer.exe' } as PidVerdict)
    })
    const guard = createOwnedTreeGuard({
      rootPid: 4242,
      recordDir,
      query: spy,
      expectedRootImage: 'powershell.exe'
    })
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(false)
    expect(outcome.report.survivors).toEqual([4242])
    expect(outcome.report.unverified[0].reason).toMatch(/foreign image 'explorer\.exe'/)
    expect(spy.kills).toEqual([])
  })

  it('awaitReady rejects the moment the worker exit settles first, with real exit info (fake worker)', async () => {
    const worker = fakeWorker({ exit: { code: 7, signal: null } })
    const started = Date.now()
    await expect(awaitReady(worker, 20_000)).rejects.toThrow(/before reporting DOUBAO_WORKER_READY/)
    const waited = Date.now() - started
    // No stall to the 20s text budget: the crash surfaced in well under a second.
    expect(waited).toBeLessThan(2_000)
  })

  it('awaitReady resolves on the readiness marker even when exit info has settled (marker wins, fake worker)', async () => {
    const worker = fakeWorker({ text: 'DOUBAO_WORKER_READY\n', exit: { code: 0, signal: null } })
    await expect(awaitReady(worker, 20_000)).resolves.toBeUndefined()
  })

  it('awaitReady rejects with the spawn error (fake worker, no spawn)', async () => {
    const worker = fakeWorker({ exit: { spawnError: 'spawn ENOENT' } })
    await expect(awaitReady(worker, 10_000)).rejects.toThrow(/spawn error: spawn ENOENT/)
  })

  it('awaitReady rejects at the deadline when the worker is never ready (negative coverage, fake worker)', async () => {
    const worker = fakeWorker({ text: 'some other output', exit: null })
    const started = Date.now()
    await expect(awaitReady(worker, 300)).rejects.toThrow(
      /did not report DOUBAO_WORKER_READY within 300ms/
    )
    const waited = Date.now() - started
    // The deadline path is real: it waited for its budget, not forever, not instantly.
    expect(waited).toBeGreaterThanOrEqual(250)
    expect(waited).toBeLessThan(2_000)
  })

  it('a guard with no nameable pids settles only through explicit absence (spawn-error disposal)', async () => {
    const caseDir = newCaseDir('fault-no-pids')
    const recordDir = newRecordDir(caseDir)
    const spy = spyingQuery({ verdicts: () => ({ state: 'absent' }) as PidVerdict })
    const guard = createOwnedTreeGuard({ rootPid: undefined, recordDir, query: spy })
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(true)
    expect(outcome.report.survivors).toEqual([])
    expect(outcome.report.killResults).toEqual([])
    expect(() => assertReapSettled(outcome)).not.toThrow()
  })

  it('verifyProcessQuerySelfCheck happy path proves alive → killed → absent with an injected probe (no processes)', async () => {
    const probe: SelfCheckProbe = {
      pid: 111,
      exitCode: null,
      killed: false,
      kill: () => {
        probe.exitCode = 1
        probe.killed = true
      },
      once: () => {}
    }
    const probeInstance: InstanceVerdict = {
      state: 'alive',
      instance: { image: 'node.exe', creationTimeMs: 42 }
    }
    let probeKilled = false
    const query: ProcessQuery = {
      queryPid: async (pid: number) =>
        probeKilled && pid === 111
          ? ({ state: 'absent' } as PidVerdict)
          : pid === process.pid || pid === 111
            ? ({ state: 'alive', image: 'node.exe' } as PidVerdict)
            : ({ state: 'absent' } as PidVerdict),
      queryInstance: async (pid: number) =>
        probeKilled && pid === 111
          ? ({ state: 'absent' } as InstanceVerdict)
          : pid === 111
            ? probeInstance
            : ({ state: 'absent' } as InstanceVerdict),
      killTree: async () => {
        probeKilled = true
        return { state: 'killed' } as KillResult
      }
    }
    await expect(verifyProcessQuerySelfCheck(query, { spawnProbe: () => probe })).resolves.toEqual({ ok: true })
  }, 30_000)

  it('verifyProcessQuerySelfCheck fails closed on every non-clean verdict (injected, no processes)', async () => {
    let killed = false
    let killRefused = false
    const makeProbe = (hasExited: () => boolean = () => true): SelfCheckProbe => ({
      pid: 111,
      // The self-check refuses kill on an exited probe (fail-closed), so exitCode is read as a
      // predicate: cases that exercise the kill branch report live until their kill happens,
      // then count as already-exited so cleanup confirms absence via the injected query.
      get exitCode() {
        return hasExited() ? 1 : null
      },
      killed: hasExited(),
      kill: () => {},
      once: () => {}
    })
    const absent = { state: 'absent' } as PidVerdict
    const cases: { name: string; query: ProcessQuery; match: RegExp; probe?: () => SelfCheckProbe }[] = [
      {
        name: 'self not provably alive',
        query: {
          queryPid: async (pid: number) =>
            pid === process.pid ? ({ state: 'unknown', reason: 'self query failed' } as PidVerdict) : absent,
          queryInstance: async () => ({ state: 'unknown', reason: 'not reached' } as InstanceVerdict),
          killTree: async () => ({ state: 'killed' } as KillResult)
        },
        match: /could not confirm this test process/
      },
      {
        name: 'probe not seen alive',
        query: {
          queryPid: async (pid: number) =>
            pid === process.pid ? ({ state: 'alive' } as PidVerdict) : ({ state: 'unknown', reason: 'probe query failed' } as PidVerdict),
          queryInstance: async () => ({ state: 'unknown', reason: 'not reached' } as InstanceVerdict),
          killTree: async () => ({ state: 'killed' } as KillResult)
        },
        match: /probe child not seen alive/
      },
      {
        name: 'probe instance identity unverifiable',
        query: {
          queryPid: async (pid: number) =>
            pid === process.pid ? ({ state: 'alive' } as PidVerdict) : ({ state: 'alive' } as PidVerdict),
          queryInstance: async () => ({ state: 'unknown', reason: 'instance query failed' } as InstanceVerdict),
          killTree: async () => ({ state: 'killed' } as KillResult)
        },
        match: /probe instance identity unverifiable/
      },
      {
        name: 'probe kill did not terminate',
        probe: () => makeProbe(() => killRefused),
        query: {
          queryPid: async (pid: number) => (pid === process.pid ? ({ state: 'alive' } as PidVerdict) : ({ state: 'alive' } as PidVerdict)),
          queryInstance: async () => ({
            state: 'alive',
            instance: { image: 'node.exe', creationTimeMs: 42 }
          } as InstanceVerdict),
          killTree: async () => {
            killRefused = true
            return { state: 'failed', reason: 'injected refusal' } as KillResult
          }
        },
        match: /probe kill did not terminate/
      },
      {
        name: 'probe absence unverifiable',
        probe: () => makeProbe(() => killed),
        query: {
          // Alive through the roundtrip; the absence re-check (after kill) comes back unknown.
          queryPid: async () =>
            killed ? ({ state: 'unknown', reason: 'absence query failed' } as PidVerdict) : ({ state: 'alive' } as PidVerdict),
          queryInstance: async () => ({
            state: 'alive',
            instance: { image: 'node.exe', creationTimeMs: 42 }
          } as InstanceVerdict),
          killTree: async () => {
            killed = true
            return { state: 'killed' } as KillResult
          }
        },
        match: /probe absence unverifiable/
      }
    ]
    for (const testCase of cases) {
      const result = await verifyProcessQuerySelfCheck(testCase.query, {
        spawnProbe: testCase.probe ?? makeProbe
      })
      expect(result.ok, testCase.name).toBe(false)
      if (!result.ok) {
        expect(result.reason, testCase.name).toMatch(testCase.match)
      }
    }
  }, 60_000)

  it('an unverified probe cleanup downgrades even a passing round-trip (never a pass with a dangling probe)', async () => {
    // A probe that refuses to die: kill() is a no-op, exitCode never settles.
    const probe: SelfCheckProbe = { pid: 111, exitCode: null, killed: false, kill: () => {}, once: () => {} }
    const query: ProcessQuery = {
      queryPid: async (pid: number) =>
        pid === process.pid
          ? ({ state: 'alive' } as PidVerdict)
          : pid === 111
            ? ({ state: 'absent' } as PidVerdict) // round-trip absence passes...
            : ({ state: 'absent' } as PidVerdict),
      queryInstance: async () => ({ state: 'unknown', reason: 'not reached' } as InstanceVerdict),
      killTree: async () => ({ state: 'failed', reason: 'escalation refused' } as KillResult) // ...but cleanup cannot
    }
    const started = Date.now()
    const result = await verifyProcessQuerySelfCheck(query, { spawnProbe: () => probe })
    // Bounded: the failed escalation path waits its kill-grace, not forever.
    expect(Date.now() - started).toBeLessThan(30_000)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toMatch(/cleanup unverified/)
    }
  }, 60_000)
})
