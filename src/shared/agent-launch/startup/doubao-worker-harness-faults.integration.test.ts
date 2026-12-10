// Lifecycle-harness fault injection for the Doubao managed-worker path (review followup round 4).
// PURE: zero spawned processes, zero real queries; every process boundary (query, kill, probe,
// worker) is injected or faked. Split out of doubao-env-carrier-worker.integration.test.ts so each
// file stays under the 800-line test cap; the real-process suites live there.
import { describe, expect, it } from 'vitest'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'

import {
  assertReapSettled,
  awaitReady,
  createOwnedTreeGuard,
  createRealProcessQuery,
  newDoubaoCaseDir,
  newDoubaoRecordDir,
  parseInstanceOutput,
  parseTasklistVerdict,
  readOwnedPidReceipt,
  verifyProcessQuerySelfCheck,
  type ExitInfo,
  type InstanceVerdict,
  type KillResult,
  type ProcessQuery,
  type PidVerdict,
  type SelfCheckProbe,
  type WorkerProcess
} from './doubao-worker-test-harness'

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
    // 133_800_000_000_000_000 ticks = 1735526400000 ms since the Unix epoch (literal, so the
    // expectation does not repeat the parser's own arithmetic).
    const ft = 133_800_000_000_000_000
    expect(parseInstanceOutput(`FT=${ft}\nIMG=node.exe\nCL=node app.js\n`, 1234)).toEqual({
      state: 'alive',
      instance: { image: 'node.exe', creationTimeMs: 1_735_526_400_000, commandLine: 'node app.js' }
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
    const caseDir = newDoubaoCaseDir('fault-unknown-query')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-kill-failure')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-reentrant')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-receipt-corrupt')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-receipt-unread')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-milestone-lost-receipt')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-no-receipt-hooks')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-spawned-no-receipt-hooks-on')
    const recordDir = newDoubaoRecordDir(caseDir)
    const spy = spyingQuery({ verdicts: () => ({ state: 'absent' }) as PidVerdict })
    const guard = createOwnedTreeGuard({ rootPid: 2727, recordDir, query: spy, receiptExpected: true })
    guard.markSpawned()
    const outcome = await guard.reap(500)
    expect(outcome.settled).toBe(false)
    expect(outcome.report.receiptReason).toMatch(/spawn milestone|spawned tree/)
    expect(() => assertReapSettled(outcome)).toThrow()
  })

  it('a receipt stamped with another run token is stale: pids unnamed, unkilled, reap unsettled', async () => {
    const caseDir = newDoubaoCaseDir('fault-token-mismatch')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-token-missing')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-token-match')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-pid-reuse-instance')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-missing-identity')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-missing-identity-survivor')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-root-instance-mismatch')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-foreign-image')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-foreign-root')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    const caseDir = newDoubaoCaseDir('fault-no-pids')
    const recordDir = newDoubaoRecordDir(caseDir)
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
    // A probe that refuses to die: kill() is a no-op, exitCode never settles. The round-trip
    // itself must SUCCEED first (alive → killed → absent), so the downgrade is what this test
    // proves; only the later cleanup escalation fails.
    const probe: SelfCheckProbe = { pid: 111, exitCode: null, killed: false, kill: () => {}, once: () => {} }
    let kills = 0
    const query: ProcessQuery = {
      queryPid: async (pid: number) =>
        pid === process.pid
          ? ({ state: 'alive' } as PidVerdict)
          : pid === 111
            ? kills === 0
              ? ({ state: 'alive' } as PidVerdict)
              : ({ state: 'absent' } as PidVerdict)
            : ({ state: 'absent' } as PidVerdict),
      queryInstance: async (pid: number) =>
        pid === 111
          ? ({ state: 'alive', instance: { image: 'node.exe', creationTimeMs: 42 } } as InstanceVerdict)
          : ({ state: 'absent' } as InstanceVerdict),
      killTree: async () => {
        kills += 1
        // The round-trip kill succeeds; the cleanup escalation is the one that fails.
        return kills === 1
          ? ({ state: 'killed' } as KillResult)
          : ({ state: 'failed', reason: 'escalation refused' } as KillResult)
      }
    }
    const started = Date.now()
    const result = await verifyProcessQuerySelfCheck(query, { spawnProbe: () => probe })
    // Bounded: the failed escalation path waits its kill-grace, not forever.
    expect(Date.now() - started).toBeLessThan(30_000)
    expect(result.ok).toBe(false)
    if (!result.ok) {
      expect(result.reason).toMatch(/round-trip passed but probe cleanup unverified/)
    }
  }, 60_000)
})
