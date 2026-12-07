import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runWorkspaceScript } from '../../../../workspace-hooks/hooks'
import { AGENT_PROMPT_STALLED_ERROR } from '../../../terminal/input/agent-prompt-submission-verification'
import { reconcileLifecycleMessage } from '../../workers/lifecycle/lifecycle-reconciliation'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import { getWorkerVerification, type WorkerVerification } from '../worker-verification-store'

it.each([false, true])(
  'requires a passing check before releasing dependents (stalled prompt: %s)',
  checkDependentRelease
)

async function checkDependentRelease(stalledPrompt: boolean) {
  const cwd = await mkdtemp(join(tmpdir(), 'orca-worker-verify-'))
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'Verify the worker result',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'Run the checks', verify: 'test' })
    const dependent = db.createTask({ runId: run.id, spec: 'Consume results', deps: [task.id] })
    const { dispatch } = db.createStartingWorkerDispatch({
      taskId: task.id,
      startOptions: {},
      creator: { kind: 'system' },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    db.prepareStartingWorkerAuthority({
      dispatchId: dispatch.id,
      handle: 'term_worker',
      paneKey: null,
      processIncarnation: null,
      worktreeId: 'worktree_verify',
      effects: [],
      setupState: 'skipped'
    })
    if (stalledPrompt) {
      db.failWorkerStart(dispatch.id, 'awaiting_agent_input', AGENT_PROMPT_STALLED_ERROR)
    } else {
      db.markWorkerDispatchReady(dispatch.id)
    }
    const report = (verification?: WorkerVerification) =>
      db.commitWorkerDoneMessageMutation(() =>
        reconcileLifecycleMessage(
          db,
          db.insertMessage({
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
    expect(db.getTask(task.id)?.status).toBe(stalledPrompt ? 'failed' : 'dispatched')
    expect(db.getTask(dependent.id)?.status).toBe('pending')
    expect(getWorkerVerification(db, task.id)).toMatchObject({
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
    expect(db.getTask(task.id)?.status).toBe('completed')
    expect(db.getTask(dependent.id)?.status).toBe('ready')
  } finally {
    db.close()
    await rm(cwd, { recursive: true, force: true })
  }
}

it('keeps the accepted circuit-break report when the coordinator reads it again', () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const run = db.createRun({
      objective: 'Recheck before completing',
      coordinatorHandle: 'term_coordinator',
      coordinatorPaneKey: null
    })
    const task = db.createTask({ runId: run.id, spec: 'Run the checks', verify: 'test' })
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
    let finalMessageId = ''
    for (let attempt = 1; attempt <= 3; attempt++) {
      const checked = db.commitWorkerDoneMessageMutation(() => {
        const message = db.insertMessage({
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
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe('circuit_broken')
    const message = db.getMessageById(finalMessageId)!
    expect(reconcileLifecycleMessage(db, message).action).toBe('failed')
    expect(db.getMessageById(finalMessageId)?.subject).toBe('Tests finished')
  } finally {
    db.close()
  }
})
