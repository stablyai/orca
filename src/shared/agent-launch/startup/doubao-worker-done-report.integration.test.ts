import { spawn } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { createOrchestrationRpcHarness } from '../../../main/runtime/rpc/methods/orchestration/rpc-test-harness'
import { projectAttemptOutcome } from '../../../main/runtime/orchestration/db/attempt-outcome-projection'

const adapterPath = fileURLToPath(new URL('./doubao-worker-adapter.mjs', import.meta.url))
const evidence = resolve(__dirname, '../../../../tmp-evidence', 'doubao-worker-done-report')
let testRoot = ''
beforeEach(() => {
  mkdirSync(evidence, { recursive: true })
  testRoot = mkdtempSync(join(evidence, 'case-'))
  vi.stubEnv('TMPDIR', testRoot)
  vi.stubEnv('TEMP', testRoot)
  vi.stubEnv('TMP', testRoot)
})
afterEach(() => vi.unstubAllEnvs())

function runAdapter(env: Record<string, string>) {
  const launchEnv = Object.fromEntries(Object.entries(process.env).filter(([key]) =>
    /^(path|systemroot|windir|comspec|pathext)$/i.test(key)
  ))
  return new Promise<{ code: number; stdout: string; stderr: string }>((resolveRun, reject) => {
    const child = spawn(process.execPath, [adapterPath], {
      cwd: testRoot,
      env: { ...launchEnv, ...env }, stdio: ['ignore', 'pipe', 'pipe'], windowsHide: true
    })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => { stdout += chunk.toString('utf8') })
    child.stderr.on('data', (chunk: Buffer) => { stderr += chunk.toString('utf8') })
    child.on('error', reject)
    child.on('close', (code) => resolveRun({ code: code ?? -1, stdout, stderr }))
  })
}

describe('Doubao worker_done adapter report (offline transport)', () => {
  it('sends the real-shaped worker_done argv and CLI reply to a fictional local reporter', async () => {
    const cli = join(testRoot, 'fake-cli.mjs')
    const reporter = join(testRoot, 'fake-orchestration-reporter.mjs')
    const received = join(testRoot, 'report.json')
    writeFileSync(cli, "import { writeSync } from 'node:fs'; writeSync(1, 'fictional worker reply\\r\\n'); process.exit(0)\n")
    writeFileSync(reporter, `import { readFileSync, writeFileSync } from 'node:fs'\nconst chunks = []\nfor await (const chunk of process.stdin) chunks.push(chunk)\nwriteFileSync(${JSON.stringify(received)}, JSON.stringify({ argv: process.argv.slice(2), body: Buffer.concat(chunks).toString('utf8') }))\n`)

    const result = await runAdapter({
      TEMP: testRoot, TMP: testRoot, TMPDIR: testRoot,
      ORCA_DOUBAO_PREFILL: 'fictional task',
      ORCA_DOUBAO_CLI: `node "${cli}"`,
      ORCA_TERMINAL_HANDLE: 'term_fixture_worker_done',
      ORCA_PANE_KEY: 'tab_fixture:worker-done',
      ORCA_ORCHESTRATION_REPORT: '1',
      ORCA_ORCHESTRATION_TASK_ID: 'task_fixture_worker_done',
      ORCA_ORCHESTRATION_DISPATCH_ID: 'ctx_fixture_worker_done',
      ORCA_ORCHESTRATION_CLI: `node "${reporter}"`,
      DOUBAO_FIXTURE_DIR: testRoot
    })

    expect(result.code).toBe(0)
    expect(result.stdout).toBe('fictional worker reply\r\n')
    expect(JSON.parse(readFileSync(received, 'utf8'))).toEqual({
      argv: [
        'orchestration', 'send', '--from', 'term_fixture_worker_done',
        '--type', 'worker_done', '--task-id', 'task_fixture_worker_done',
        '--dispatch-id', 'ctx_fixture_worker_done', '--outcome', 'succeeded',
        '--subject', 'doubao worker task completed', '--body-file', '-'
      ],
      body: 'fictional worker reply'
    })
    expect(result.stderr).toContain('worker_done report sent through the orchestration mail lane')
    expect(JSON.parse(readFileSync(join(testRoot, 'report-attempt.json'), 'utf8')))
      .toMatchObject({ attempted: true, result: { status: 'sent' } })
  }, 30_000)

  it('settles the coordinator Dispatch from the adapter report and retains its session', async () => {
    const harness = createOrchestrationRpcHarness()
    const { db, runtime, ctx } = harness.setup()
    const worker = 'term_fixture_worker_done'
    const paneKey = 'tab_fixture:worker-done'
    const processIncarnation = `runtime_test:${worker}:1`
    vi.spyOn(runtime, 'getTerminalPaneKey').mockImplementation((handle) =>
      handle === 'term_coord' ? 'tab_coord:aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa'
        : handle === worker ? paneKey : null
    )

    try {
      const task = db.createTask({ spec: 'fictional coordinator settlement task' })
      const { dispatch } = db.createStartingWorkerDispatch({
        taskId: task.id,
        creator: { kind: 'system' },
        maxDepth: 10,
        startOptions: { agent: 'doubao' }
      })
      db.prepareStartingWorkerAuthority({
        dispatchId: dispatch.id,
        handle: worker,
        paneKey,
        processIncarnation,
        worktreeId: 'worktree_fixture_worker_done',
        effects: [],
        setupState: 'not_applicable',
        terminalOwnership: 'created'
      })
      db.markWorkerDispatchReady(dispatch.id)

      const cli = join(testRoot, 'settling-fixture-cli.mjs')
      const reporter = join(testRoot, 'settling-fixture-reporter.mjs')
      const received = join(testRoot, 'settling-report.json')
      const sessionId = 'fixture-session-retained-after-worker-done'
      const reply = 'Fictional CLI reply: the offline task is complete.'
      writeFileSync(cli, `import { writeSync } from 'node:fs'\nwriteSync(2, ${JSON.stringify(JSON.stringify({ type: 'session', session_id: sessionId }) + '\n')})\nwriteSync(1, ${JSON.stringify(reply)})\n`)
      writeFileSync(reporter, `import { writeFileSync } from 'node:fs'\nconst chunks = []\nfor await (const chunk of process.stdin) chunks.push(chunk)\nwriteFileSync(${JSON.stringify(received)}, JSON.stringify({ argv: process.argv.slice(2), body: Buffer.concat(chunks).toString('utf8') }))\n`)

      const result = await runAdapter({
        TMPDIR: testRoot, TEMP: testRoot, TMP: testRoot,
        ORCA_DOUBAO_PREFILL: 'fictional task prompt',
        ORCA_DOUBAO_CLI: `node "${cli}"`,
        ORCA_TERMINAL_HANDLE: worker,
        ORCA_PANE_KEY: paneKey,
        ORCA_ORCHESTRATION_REPORT: '1',
        ORCA_ORCHESTRATION_TASK_ID: task.id,
        ORCA_ORCHESTRATION_DISPATCH_ID: dispatch.id,
        ORCA_ORCHESTRATION_CLI: `node "${reporter}"`
      })
      expect(result.code).toBe(0)
      expect(result.stdout).toBe(reply)
      expect(JSON.parse(readFileSync(received, 'utf8'))).toEqual({
        argv: [
          'orchestration', 'send', '--from', worker, '--type', 'worker_done',
          '--task-id', task.id, '--dispatch-id', dispatch.id, '--outcome', 'succeeded',
          '--subject', 'doubao worker task completed', '--body-file', '-'
        ],
        body: reply
      })

      const report = JSON.parse(readFileSync(received, 'utf8')) as { argv: string[]; body: string }
      const valueAfter = (flag: string): string => {
        const index = report.argv.indexOf(flag)
        expect(index).toBeGreaterThanOrEqual(0)
        return report.argv[index + 1] ?? ''
      }
      const settled = await harness.call('orchestration.send', {
        from: valueAfter('--from'),
        subject: valueAfter('--subject'),
        type: valueAfter('--type'),
        payload: JSON.stringify({
          taskId: valueAfter('--task-id'),
          dispatchId: valueAfter('--dispatch-id'),
          outcome: valueAfter('--outcome')
        }),
        body: report.body,
        senderPaneKey: paneKey,
        waitForLifecycleSettlement: true
      }, ctx) as { lifecycle?: { action?: string } }

      expect(settled.lifecycle?.action).toBe('completed')
      expect(db.getDispatchContextById(dispatch.id)?.status).toBe('completed')
      expect(db.getTask(task.id)?.status).toBe('completed')
      expect(db.getWorkerDispatch(dispatch.id)?.state).toBe('succeeded')
      expect(db.getAttemptObservationFacts(dispatch.id).find((fact) => fact.facet === 'worker_report')?.payload)
        .toMatchObject({ status: 'accepted', outcome: 'succeeded' })
      expect(projectAttemptOutcome({
        dispatchId: dispatch.id,
        taskId: task.id,
        facts: db.getAttemptObservationFacts(dispatch.id),
        authorityNow: { home: Date.now() }
      })).toMatchObject({ outcome: 'succeeded', outcomeSource: 'worker_report' })
      expect(db.db.prepare("SELECT body FROM messages WHERE type = 'worker_done'").get())
        .toEqual({ body: reply })
      expect(JSON.parse(db.getWorkerTerminalResourceByOwner(dispatch.id)!.resume_session!))
        .toMatchObject({
          agent: 'doubao',
          providerSession: { key: 'session_id', id: sessionId }
        })
    } finally {
      harness.cleanup()
    }
  }, 30_000)
})
