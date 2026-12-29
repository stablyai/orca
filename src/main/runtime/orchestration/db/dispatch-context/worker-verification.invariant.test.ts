import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runProcess } from '@orca/process-host'
import { expect, it } from 'vitest'
import { runWorkspaceScript } from '../../../../workspace-hooks/run-workspace-script'
import { AGENT_PROMPT_STALLED_ERROR } from '../../../terminal/input/agent-prompt-submission-verification'
import { reconcileLifecycleMessage } from '../../workers/lifecycle/lifecycle-reconciliation'
import { configuredVerificationCommand } from '../../workers/reports/worker-verification-config'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import { taskVerificationReceipt, type WorkerVerification } from '../worker-verification-store'

it('does not run a path-only verifier when two SSH projects share that path', () => {
  const one = { id: 'repo_one', path: '/srv/project', displayName: 'Project', connectionId: 'one' }
  const two = { ...one, id: 'repo_two', connectionId: 'two' }
  const config = JSON.stringify({
    'ssh:one|/srv/project': { test: 'test-one' },
    '/srv/project': { test: 'test-unqualified' }
  })

  expect(configuredVerificationCommand(config, one, 'ssh:one', 'test', () => [one, two])).toBe(
    'test-one'
  )
  expect(
    configuredVerificationCommand(config, two, 'ssh:two', 'test', () => [one, two])
  ).toBeUndefined()
  expect(configuredVerificationCommand(config, two, 'ssh:two', 'test', () => [two])).toBe(
    'test-unqualified'
  )
})

it.skipIf(process.platform === 'win32')(
  'waits for a TERM-ignoring verifier descendant to exit before returning a timeout',
  async () => {
    const cwd = await mkdtemp(join(tmpdir(), 'orca-native-verify-'))
    try {
      const result = await runWorkspaceScript(
        'verify',
        'trap "" TERM; sleep 60 & printf "child=%s\n" "$!"; wait',
        cwd,
        { path: cwd, id: 'repo_verify', displayName: 'Verify' },
        undefined,
        { timeoutMs: 1_000, outputTailBytes: 1_024 }
      )
      const pid = result.output.match(/child=(\d+)/)?.[1]
      expect(pid).toBeDefined()
      expect(result.success).toBe(false)
      expect(result.terminationUnconfirmed).toBeUndefined()
      const processState = await runProcess({ program: 'ps', args: ['-o', 'stat=', '-p', pid!] })
      expect(processState.stdout.trim()).toMatch(/^(?:Z.*)?$/)
    } finally {
      await rm(cwd, { recursive: true, force: true })
    }
  },
  10_000
)

it.each([false, true])(
  'requires a passing check before releasing dependents (stalled prompt: %s)',
  checkDependentRelease
)

async function checkDependentRelease(stalledPrompt: boolean) {
  const cwd = await mkdtemp(join(tmpdir(), 'orca-worker-verify-'))
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.runs.createRun({
      objective: 'Verify the worker result',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const task = db.tasks.createTask({ runId: run.id, spec: 'Run the checks', verify: 'test' })
    const dependent = db.tasks.createTask({
      runId: run.id,
      spec: 'Consume results',
      deps: [task.id]
    })
    const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
      taskId: task.id,
      startOptions: {},
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    db.workerAuthority.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey: null,
      processIncarnation: null,
      worktreeId: 'worktree_verify',
      effects: [],
      setupState: 'skipped'
    })
    if (stalledPrompt) {
      db.workerDispatches.failWorkerStart(
        dispatch.id,
        'awaiting_agent_input',
        AGENT_PROMPT_STALLED_ERROR
      )
    } else {
      db.workerDispatches.markWorkerDispatchReady(dispatch.id)
    }
    const report = (verification?: WorkerVerification) =>
      db.messages.commitMessageMutation(() =>
        reconcileLifecycleMessage(
          db,
          db.messages.insertMessage({
            from: 'term_worker',
            to: `run:${run.id}`,
            subject: 'Tests finished',
            type: 'worker_done',
            payload: JSON.stringify({
              taskId: task.id,
              dispatchId: dispatch.id,
              outcome: 'succeeded',
              verification: { status: 'passed', exitCode: 0 }
            }),
            runId: run.id
          }),
          undefined,
          verification
        )
      )

    expect(report()).toMatchObject({ action: 'rejected', code: 'verification_required' })
    const check = await runWorkspaceScript(
      'verify',
      "node -e \"process.stderr.write('old output'.repeat(100)); process.stderr.write('failed check'); process.exit(7)\"",
      cwd,
      { path: cwd, id: 'repo_verify', displayName: 'Verify' },
      undefined,
      { outputTailBytes: 12 }
    )
    expect(check.exitCode).toBe(7)
    expect(check.output).toContain('failed check')
    expect(check.output).not.toContain('old output')
    expect(
      report({
        status: 'failed',
        exitCode: check.exitCode ?? null,
        outputTail: check.output
      })
    ).toMatchObject({ action: 'rejected', code: 'verification_failed' })
    expect(db.tasks.getTask(task.id)?.status).toBe(stalledPrompt ? 'failed' : 'dispatched')
    expect(db.tasks.getTask(dependent.id)?.status).toBe('pending')
    expect(taskVerificationReceipt(db.tasks.getTask(task.id)!)).toMatchObject({
      dispatchId: dispatch.id,
      status: 'failed',
      exitCode: 7,
      failedChecks: 1
    })

    const passed = await runWorkspaceScript(
      'verify',
      'node -e "process.stdout.write(\'passed check\')"',
      cwd,
      { path: cwd, id: 'repo_verify', displayName: 'Verify' }
    )
    expect(passed.success).toBe(true)
    expect(report({ status: 'passed', exitCode: 0, outputTail: passed.output })).toMatchObject({
      action: 'completed'
    })
    expect(db.tasks.getTask(task.id)?.status).toBe('completed')
    expect(db.tasks.getTask(dependent.id)?.status).toBe('ready')
  } finally {
    db.close()
    await rm(cwd, { recursive: true, force: true })
  }
}

it('keeps the accepted circuit-break report when the coordinator reads it again', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.runs.createRun({
      objective: 'Recheck before completing',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const task = db.tasks.createTask({ runId: run.id, spec: 'Run the checks', verify: 'test' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    let finalMessageId = ''
    for (let attempt = 1; attempt <= 3; attempt++) {
      const checked = db.messages.commitMessageMutation(() => {
        const message = db.messages.insertMessage({
          from: 'term_worker',
          to: `run:${run.id}`,
          subject: 'Tests finished',
          type: 'worker_done',
          payload: JSON.stringify({
            taskId: task.id,
            dispatchId: dispatch.id,
            outcome: 'succeeded'
          }),
          runId: run.id
        })
        finalMessageId = message.id
        return reconcileLifecycleMessage(db, message, undefined, {
          status: 'failed',
          exitCode: 7,
          outputTail: 'failed check'
        })
      })
      expect(checked.action).toBe(attempt === 3 ? 'failed' : 'rejected')
    }
    expect(db.dispatches.getDispatchContextById(dispatch.id)?.status).toBe('circuit_broken')
    const message = db.inbox.getMessageById(finalMessageId)!
    expect(reconcileLifecycleMessage(db, message).action).toBe('failed')
    expect(db.inbox.getMessageById(finalMessageId)?.subject).toBe('Tests finished')
  } finally {
    db.close()
  }
})
