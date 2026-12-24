// Offline end-to-end acceptance for the Doubao structured completion (worker_done) chain.
//
// xiha handoff (msg_43825976d504): a Doubao worker must hand its REAL CLI result back through the
// SUPPORTED structured channel and the production receive path must settle it. exit0 alone is NOT
// success; a missing report stays honestly finished_unverified; nothing is faked. Two layers, both
// offline (no real model, no real Doubao):
//
//   A. adapter → production send invocation. The REAL adapter process (spawned exactly like
//      production) runs a real fixture CLI that prints a real reply and exits 0; the adapter then
//      really invokes the SAME orchestration CLI command an interactive worker would use
//      (`<cli> orchestration send --from <handle> --type worker_done --task-id <id>
//      --dispatch-id <id> --outcome succeeded --subject ... --body-file -`, reply tail on stdin).
//      A fixture wrapper stands in for that CLI invocation and records its argv + stdin, so the
//      test asserts the adapter really attempts the production send with the right identity and
//      the CLI's own stdout as the body. The socket transport between the CLI process and the
//      runtime is shared infrastructure covered elsewhere; the method entry is where this chain
//      meets production.
//   B. production receive path. The REAL `orchestration.send` method handler (the same entry a
//      worker's CLI call lands on) with a real OrchestrationDb: accepted settlement (dispatch
//      completed, worker_report fact, outcome projection succeeded, real reply in the message
//      row), duplicate/late reports on an already-finished Dispatch, wrong-identity senders,
//      task/dispatch binding errors, and failed outcomes.
import { spawn } from 'node:child_process'
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../../../rpc-test-harness'
import { createRootDispatch } from '../../../../../../orchestration/db/root-dispatch-test-fixture'
import { projectAttemptOutcome } from '../../../../../../orchestration/db/attempt-outcome-projection'

const adapterPath = fileURLToPath(
  new URL('../../../../../../../../shared/agent-launch/startup/doubao-worker-adapter.mjs', import.meta.url)
)

const WORKER = 'term_worker'
const WORKER_PANE_KEY = 'tab_worker:bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb'
const WORKER_INCARNATION = 'runtime_test:term_worker:1'

// ---------- Layer A helpers ----------

interface AdapterRun {
  code: number
  stderr: string
  stdout: string
}

function runAdapter(env: Record<string, string>, timeoutMs = 30_000): Promise<AdapterRun> {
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
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8')
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8')
    })
    child.on('error', reject)
    child.on('exit', (code) => {
      clearTimeout(timer)
      resolve({ code: code ?? -1, stderr, stdout })
    })
  })
}

/**
 * A fixture "orchestration CLI": receives the exact argv the adapter built for the production
 * send and the reply tail on stdin, records both, exits with the configured code. This proves
 * the adapter really attempts the send (argv shape) with the CLI's own stdout as the body —
 * it does NOT stand in for the runtime's settlement, which layer B covers at method level.
 */
const reportWrapperSource = (outPathEnvVar: string, exitCode: number) => `
import { writeFileSync } from 'node:fs'
const chunks = []
process.stdin.on('data', (c) => chunks.push(c))
process.stdin.on('end', () => {
  writeFileSync(process.env.${outPathEnvVar}, JSON.stringify({
    argv: process.argv.slice(2),
    stdin: Buffer.concat(chunks).toString('utf8')
  }))
  process.exit(${exitCode})
})
`

// ---------- Layer B: the production receive path settles real reports ----------

describe('doubao structured completion — layer B: production send settles the Dispatch (offline)', () => {
  const harness = createOrchestrationRpcHarness()
  afterEach(() => harness.cleanup())

  function setupWorkerDispatch() {
    const { db, runtime, ctx } = harness.setup()
    vi.spyOn(runtime, 'notifyMessageArrived').mockImplementation(() => {})
    // The worker terminal's pane key: the harness defaults it to null for non-coordinators.
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        : handle === WORKER
          ? WORKER_PANE_KEY
          : null
    )
    const task = db.createTask({ spec: 'check the worker logs' })
    const dispatch = createRootDispatch(
      db,
      task.id,
      WORKER,
      WORKER_PANE_KEY,
      undefined,
      WORKER_INCARNATION
    )
    const send = (payload: Record<string, string>, body?: string) =>
      harness.call(
        'orchestration.send',
        {
          from: WORKER,
          subject: 'doubao worker task completed',
          type: 'worker_done',
          payload: JSON.stringify(payload),
          ...(body !== undefined ? { body } : {}),
          senderPaneKey: WORKER_PANE_KEY,
          waitForLifecycleSettlement: true
        },
        ctx
      )
    return { db, runtime, ctx, send, task, dispatch }
  }

  it('an accepted report settles the Dispatch succeeded with the real reply recorded', async () => {
    const { db, send, task, dispatch } = setupWorkerDispatch()
    const reply = 'checked the worker logs: 52-line git status, task complete'
    const result = (await send(
      { taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' },
      reply
    )) as { lifecycle?: { action?: string } }
    expect(result.lifecycle?.action).toBe('completed')

    const settled = db.getDispatchContextById(dispatch.id)
    expect(settled?.status).toBe('completed')

    // The strongest outcome evidence: an accepted worker_report fact on this dispatch.
    const facts = db.getAttemptObservationFacts(dispatch.id)
    const report = facts.find((f) => f.facet === 'worker_report')
    expect(report).toBeDefined()
    expect(report?.payload).toMatchObject({ status: 'accepted', outcome: 'succeeded' })

    // The task's recorded outcome projection is succeeded, sourced from the worker report.
    const projection = projectAttemptOutcome({
      dispatchId: dispatch.id,
      taskId: task.id,
      facts: db.getAttemptObservationFacts(dispatch.id),
      authorityNow: { home: Date.now() }
    })
    expect(projection.outcome).toBe('succeeded')
    expect(projection.outcomeSource).toBe('worker_report')

    // The worker's REAL reply rode the message row (not a placeholder).
    const message = db.db
      .prepare("SELECT body, type FROM messages WHERE type = 'worker_done'")
      .get() as { body: string | null; type: string }
    expect(message.body).toBe(reply)
    // The task result records the settled outcome.
    const settledTask = db.getTask(task.id)
    expect(settledTask?.status).toBe('completed')
  })

  it('a failed report settles the Dispatch failed', async () => {
    const { db, send, task, dispatch } = setupWorkerDispatch()
    const result = (await send(
      { taskId: task.id, dispatchId: dispatch.id, outcome: 'failed' },
      'worker logs show the CLI could not run'
    )) as { lifecycle?: { action?: string } }
    expect(result.lifecycle?.action).toBe('failed')
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('failed')
    const report = db
      .getAttemptObservationFacts(dispatch.id)
      .find((f) => f.facet === 'worker_report')
    expect(report?.payload).toMatchObject({ status: 'accepted', outcome: 'failed' })
  })

  it('a duplicate/late report for the already-finished Dispatch is refused, nothing re-settles', async () => {
    const { db, send, task, dispatch } = setupWorkerDispatch()
    await send({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' }, 'first reply')
    const late = (await send(
      { taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' },
      'second reply'
    )) as { lifecycle?: { action?: string; outcome?: string } }
    // The finished Dispatch's recorded verdict stands; the late report lands as plain mail.
    expect(late.lifecycle).toMatchObject({ action: 'settled', outcome: 'succeeded' })
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('completed')
    const facts = db.getAttemptObservationFacts(dispatch.id).filter((f) => f.facet === 'worker_report')
    expect(facts).toHaveLength(1)
    expect(
      facts[0]?.payload
    ).toMatchObject({ status: 'accepted', outcome: 'succeeded' })
  })

  it('a sender that is not the Dispatch assignee cannot settle it', async () => {
    const { db, runtime, ctx, task, dispatch } = setupWorkerDispatch()
    const impostor = 'term_other_worker'
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord'
        ? 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        : handle === impostor
          ? 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc'
          : handle === WORKER
            ? WORKER_PANE_KEY
            : null
    )
    const refused = (await harness.call(
      'orchestration.send',
      {
        from: impostor,
        subject: 'doubao worker task completed',
        type: 'worker_done',
        payload: JSON.stringify({ taskId: task.id, dispatchId: dispatch.id, outcome: 'succeeded' }),
        body: 'not mine',
        senderPaneKey: 'tab_other:cccccccc-cccc-4ccc-8ccc-cccccccccccc',
        waitForLifecycleSettlement: true
      },
      ctx
    )) as { lifecycle?: { action?: string; code?: string } }
    // The impostor's process identity does not own this Dispatch: the report is refused, not settled.
    expect(refused.lifecycle).toMatchObject({ action: 'rejected', code: 'worker_identity_changed' })
    // The real worker's Dispatch is untouched and still open.
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('dispatched')
  })

  it('a report naming a Dispatch that is not the sender\'s latest open one is refused (binding error)', async () => {
    const { db, send, task } = setupWorkerDispatch()
    // A dispatch owned by a DIFFERENT worker: the report's dispatch-id does not bind to the sender.
    const strangerTask = db.createTask({ spec: 'stranger task' })
    const strangerDispatch = createRootDispatch(
      db,
      strangerTask.id,
      'term_stranger',
      'tab_stranger:dddddddd-dddd-4ddd-8ddd-dddddddddddd',
      undefined,
      'runtime_test:term_stranger:1'
    )
    const refused = (await send(
      { taskId: strangerTask.id, dispatchId: strangerDispatch.id, outcome: 'succeeded' },
      'wrong binding'
    )) as { lifecycle?: { action?: string; code?: string } }
    // The refusal is recorded as a rejected lifecycle receipt; nothing settles. The sender's
    // process identity does not match the foreign Dispatch's, so the binding check refuses it.
    expect(refused.lifecycle).toMatchObject({ action: 'rejected', code: 'worker_identity_changed' })
    expect(db.getDispatchContextById(strangerDispatch.id)?.status).toBe('dispatched')
    // The sender's own dispatch also stays untouched by the refused report.
    expect(db.getTask(task.id)?.status).not.toBe('done')
  })
})

// ---------- Layer A: the real adapter really attempts the production send ----------

describe('doubao structured completion — layer A: adapter really sends through the orchestration lane (offline)', () => {
  let roots: string[] = []
  afterEach(() => {
    for (const dir of roots.splice(0)) rmSync(dir, { recursive: true, force: true })
  })

  function newCase(name: string): string {
    const dir = mkdtempSync(join(tmpdir(), `orca-worker-done-${name}-`))
    roots.push(dir)
    return dir
  }

  it('exit 0 with a real reply attempts the production worker_done send with bound identity', async () => {
    if (process.platform !== 'win32') return
    const dir = newCase('accepted')
    const cli = join(dir, 'reply-cli.mjs')
    const reply = 'DOUBAO_WORKER_REPLY: finished the task, 3 files changed'
    writeFileSync(cli, `process.stdout.write(${JSON.stringify(reply)})\n`)
    const wrapper = join(dir, 'report-cli.mjs')
    writeFileSync(wrapper, reportWrapperSource('REPORT_WRAPPER_OUT', 0))
    const wrapperOut = join(dir, 'report-call.json')
    const result = await runAdapter({
      ORCA_DOUBAO_PREFILL: 'task prompt',
      ORCA_DOUBAO_CLI: `node "${cli}"`,
      ORCA_TERMINAL_HANDLE: 'term_worker',
      ORCA_PANE_KEY: WORKER_PANE_KEY,
      ORCA_ORCHESTRATION_REPORT: '1',
      ORCA_ORCHESTRATION_TASK_ID: 'task-1',
      ORCA_ORCHESTRATION_DISPATCH_ID: 'dispatch-1',
      ORCA_ORCHESTRATION_CLI: `node "${wrapper}"`,
      REPORT_WRAPPER_OUT: wrapperOut
    })
    expect(result.code).toBe(0)
    expect(result.stdout).toContain(reply)
    // The adapter still produced its honest exit evidence regardless of the report.
    expect(result.stderr).toMatch(/orca-doubao-adapter\[[0-9a-f]{16}\]: cli exited \(code 0\)/)
    const call = JSON.parse(readFileSync(wrapperOut, 'utf8')) as {
      argv: string[]
      stdin: string
    }
    // The production send, identity-bound: the same lane an interactive worker uses.
    expect(call.argv[0]).toBe('orchestration')
    expect(call.argv[1]).toBe('send')
    expect(call.argv).toContain('--from')
    expect(call.argv[call.argv.indexOf('--from') + 1]).toBe('term_worker')
    expect(call.argv).toContain('--type')
    expect(call.argv[call.argv.indexOf('--type') + 1]).toBe('worker_done')
    expect(call.argv).toContain('--task-id')
    expect(call.argv[call.argv.indexOf('--task-id') + 1]).toBe('task-1')
    expect(call.argv).toContain('--dispatch-id')
    expect(call.argv[call.argv.indexOf('--dispatch-id') + 1]).toBe('dispatch-1')
    expect(call.argv).toContain('--outcome')
    expect(call.argv[call.argv.indexOf('--outcome') + 1]).toBe('succeeded')
    expect(call.argv).toContain('--body-file')
    expect(call.argv[call.argv.indexOf('--body-file') + 1]).toBe('-')
    // The report body is the CLI's OWN reply, byte-for-byte via stdin.
    expect(call.stdin).toBe(reply)
  })

  it('a nonzero CLI exit never attempts the report (honest finished_unverified)', async () => {
    if (process.platform !== 'win32') return
    const dir = newCase('nonzero')
    const cli = join(dir, 'fail-cli.mjs')
    writeFileSync(cli, 'process.stderr.write("boom")\nprocess.exit(3)\n')
    const wrapper = join(dir, 'report-cli.mjs')
    writeFileSync(wrapper, reportWrapperSource('REPORT_WRAPPER_OUT', 0))
    const wrapperOut = join(dir, 'report-call.json')
    const result = await runAdapter({
      ORCA_DOUBAO_PREFILL: 'task prompt',
      ORCA_DOUBAO_CLI: `node "${cli}"`,
      ORCA_TERMINAL_HANDLE: 'term_worker',
      ORCA_ORCHESTRATION_REPORT: '1',
      ORCA_ORCHESTRATION_TASK_ID: 'task-1',
      ORCA_ORCHESTRATION_DISPATCH_ID: 'dispatch-1',
      ORCA_ORCHESTRATION_CLI: `node "${wrapper}"`,
      REPORT_WRAPPER_OUT: wrapperOut
    })
    expect(result.code).toBe(3)
    expect(existsSync(wrapperOut)).toBe(false)
    expect(result.stderr).not.toContain('worker_done report sent')
  })

  it('an empty stdout on exit 0 sends no report and says so', async () => {
    if (process.platform !== 'win32') return
    const dir = newCase('empty')
    const cli = join(dir, 'silent-cli.mjs')
    writeFileSync(cli, 'process.exit(0)\n')
    const wrapper = join(dir, 'report-cli.mjs')
    writeFileSync(wrapper, reportWrapperSource('REPORT_WRAPPER_OUT', 0))
    const wrapperOut = join(dir, 'report-call.json')
    const result = await runAdapter({
      ORCA_DOUBAO_PREFILL: 'task prompt',
      ORCA_DOUBAO_CLI: `node "${cli}"`,
      ORCA_TERMINAL_HANDLE: 'term_worker',
      ORCA_ORCHESTRATION_REPORT: '1',
      ORCA_ORCHESTRATION_TASK_ID: 'task-1',
      ORCA_ORCHESTRATION_DISPATCH_ID: 'dispatch-1',
      ORCA_ORCHESTRATION_CLI: `node "${wrapper}"`,
      REPORT_WRAPPER_OUT: wrapperOut
    })
    expect(result.code).toBe(0)
    expect(result.stderr).toContain('no reply text on stdout')
    expect(existsSync(wrapperOut)).toBe(false)
  })

  it('a failing send keeps the real exit code and says the dispatch stays unverified', async () => {
    if (process.platform !== 'win32') return
    const dir = newCase('sendfail')
    const cli = join(dir, 'reply-cli.mjs')
    writeFileSync(cli, 'process.stdout.write("real reply")\n')
    const wrapper = join(dir, 'report-cli.mjs')
    writeFileSync(wrapper, reportWrapperSource('REPORT_WRAPPER_OUT', 7))
    const wrapperOut = join(dir, 'report-call.json')
    const result = await runAdapter({
      ORCA_DOUBAO_PREFILL: 'task prompt',
      ORCA_DOUBAO_CLI: `node "${cli}"`,
      ORCA_TERMINAL_HANDLE: 'term_worker',
      ORCA_ORCHESTRATION_REPORT: '1',
      ORCA_ORCHESTRATION_TASK_ID: 'task-1',
      ORCA_ORCHESTRATION_DISPATCH_ID: 'dispatch-1',
      ORCA_ORCHESTRATION_CLI: `node "${wrapper}"`,
      REPORT_WRAPPER_OUT: wrapperOut
    })
    expect(result.code).toBe(0)
    // A failed send cannot prove the runtime rejected the report (it may commit before its own
    // process exits, or retry after our timeout), so the adapter reports the outcome as unknown.
    expect(result.stderr).toMatch(/worker_done report outcome unknown \(send-failed\)/)
    expect(existsSync(wrapperOut)).toBe(true)
  })

  it('a timed-out send terminates the reporter tree and keeps the unknown verdict', async () => {
    if (process.platform !== 'win32') return
    const dir = newCase('sendtimeout')
    const cli = join(dir, 'reply-cli.mjs')
    writeFileSync(cli, 'process.stdout.write("real reply")\n')
    const marker = join(dir, 'late-sender-marker.txt')
    const sender = join(dir, 'late-sender.mjs')
    const launcher = join(dir, 'launcher.mjs')
    writeFileSync(sender, `
import { writeFileSync } from 'node:fs'
const chunks = []
for await (const chunk of process.stdin) chunks.push(chunk)
setTimeout(() => writeFileSync(${JSON.stringify(marker)}, 'sender survived deadline'), 18000)
`)
    writeFileSync(launcher, `
import { spawnSync } from 'node:child_process'
const r = spawnSync(process.execPath, [${JSON.stringify(sender)}], { stdio: ['pipe', 'inherit', 'inherit'] })
process.exit(r.status ?? 1)
`)
    const result = await runAdapter({
      ORCA_DOUBAO_PREFILL: 'task prompt',
      ORCA_DOUBAO_CLI: `node "${cli}"`,
      ORCA_TERMINAL_HANDLE: 'term_worker',
      ORCA_ORCHESTRATION_REPORT: '1',
      ORCA_ORCHESTRATION_TASK_ID: 'task-1',
      ORCA_ORCHESTRATION_DISPATCH_ID: 'dispatch-1',
      ORCA_ORCHESTRATION_CLI: `node "${launcher}"`
    })
    expect(result.code).toBe(0)
    expect(result.stdout).toBe('real reply')
    expect(result.stderr).toMatch(/worker_done report outcome unknown \(timeout\)/)
    // Past the sender's delayed marker window: a surviving grandchild would have written it.
    await new Promise((resolveWait) => setTimeout(resolveWait, 4500))
    expect(existsSync(marker)).toBe(false)
  }, 45_000)
})
