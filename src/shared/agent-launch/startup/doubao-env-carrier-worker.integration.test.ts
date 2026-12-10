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
// doubao-worker-test-harness.ts. SUITE SEPARATION: the PURE fault-injection suite lives in
// doubao-worker-harness-faults.integration.test.ts — zero spawned processes, zero real queries;
// every process boundary (query, kill, probe, worker) is injected or faked there. The only suites
// that spawn real processes are the gated ones below, and their gate (verifyProcessQuerySelfCheck)
// is computed LAZILY in beforeAll — never at module load — so importing this file spawns nothing.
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
import { copyFileSync, mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  awaitExit,
  awaitReady,
  createRealProcessQuery,
  exitCodeOf,
  launchWorkerProcess,
  newDoubaoCaseDir,
  newDoubaoRecordDir,
  readOwnedPidReceipt,
  runBounded,
  verifyProcessQuerySelfCheck,
  type ProcessQuerySelfCheck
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
  return newDoubaoCaseDir(label)
}

function installFixture(caseDir: string, fixtureBasename: string): string {
  const dirWithSpaces = join(caseDir, 'space path launcher')
  mkdirSync(dirWithSpaces, { recursive: true })
  const target = join(dirWithSpaces, fixtureBasename)
  copyFileSync(FIXTURE_SOURCE, target)
  return target
}

function newRecordDir(caseDir: string, label?: string): string {
  return newDoubaoRecordDir(caseDir, label)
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
      await expectWorkerLiveBeforeDispose(worker)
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
      await expectWorkerLiveBeforeDispose(worker)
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
      const pid = probe.pid as number
      await expect(query.queryPid(pid)).resolves.toMatchObject({ state: 'alive' })
      // Termination goes through the instance-checked boundary: a pid-only kill could hit a
      // different process that reused this pid between the query and the kill.
      const identity = await query.queryInstance(pid)
      expect(identity.state).toBe('alive')
      if (identity.state === 'alive') {
        const recheck = await query.queryInstance(pid)
        expect(recheck.state).toBe('alive')
        if (recheck.state === 'alive') {
          expect(recheck.instance.creationTimeMs).toBe(identity.instance.creationTimeMs)
        }
        await expect(query.killTree(pid)).resolves.toEqual({ state: 'killed' })
      }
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

/** A disposed tree is only evidence when it was running first: a worker that already exited
 *  makes the reap settle trivially, which would let a cancel/watchdog test pass with no target. */
async function expectWorkerLiveBeforeDispose(
  worker: ReturnType<typeof launchWorkerProcess>
): Promise<void> {
  expect(worker.settledExit()).toBeNull()
  expect(worker.pid).not.toBeUndefined()
  await expect(createRealProcessQuery().queryPid(worker.pid as number)).resolves.toMatchObject({
    state: 'alive'
  })
}

/** result.json must not exist — the run never completed. Only a missing file is absence: an
 *  unreadable one would let the watchdog/cancel tests pass without proving anything. */
function mkCompletionAbsent(recordDir: string): boolean {
  try {
    readFileSync(join(recordDir, 'result.json'), 'utf8')
    return false
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
      return true
    }
    throw error
  }
}
