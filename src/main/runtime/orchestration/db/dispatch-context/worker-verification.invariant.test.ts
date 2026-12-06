import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { runWorkspaceScript } from '../../../../workspace-hooks/hooks'
import { reconcileLifecycleMessage } from '../../workers/lifecycle/lifecycle-reconciliation'
import { OrchestrationDb } from '../orchestration-db'
import { createRootDispatch } from '../root-dispatch-test-fixture'
import { getWorkerVerification, type WorkerVerification } from '../worker-verification-store'

it('only a passing runtime check settles the Dispatch and releases dependents', async () => {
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
    const dispatch = createRootDispatch(db, task.id, 'term_worker')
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
      'node -e "process.stdout.write(\'failed check\'); process.exit(7)"',
      cwd,
      { path: cwd, id: 'repo_verify', displayName: 'Verify' }
    )
    expect(check.exitCode).toBe(7)
    expect(
      report({
        status: 'failed',
        exitCode: check.exitCode ?? null,
        outputTail: check.output
      })
    ).toMatchObject({ action: 'rejected', code: 'verification_failed' })
    expect(db.getTask(task.id)?.status).toBe('dispatched')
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
})
