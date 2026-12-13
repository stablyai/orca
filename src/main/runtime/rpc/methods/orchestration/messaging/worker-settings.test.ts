import { expect, it, vi } from 'vitest'
import {
  createWorkerReleaseFixture,
  workerPaneKey,
  workerIncarnation
} from '../worker/release/worker-release.test-fixture'
import { bindWorkerRuntime } from '../../../../orchestration/workers/launch/worker-runtime'
import { structuredWorkerIdentities } from '../../../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'

it('binds once, skips unchanged writes and stamps only admitted settings on completion', async () => {
  const { db, call, startWorker, activeRunId } = createWorkerReleaseFixture()
  const sessionId = 'worker-runtime-test'
  const existing = vi.fn(() => db)
  try {
    expect(bindWorkerRuntime(sessionId, existing)).toBeUndefined()
    expect(existing).not.toHaveBeenCalled()
    const { taskId, dispatchId } = await startWorker()
    structuredWorkerIdentities.register({
      sessionId,
      handle: 'term_worker',
      paneKey: workerPaneKey,
      agent: 'codex',
      processIncarnation: workerIncarnation,
      worktreeId: 'repo::worktree',
      hostScope: { kind: 'local', hostId: 'local' }
    })
    const record = bindWorkerRuntime(sessionId, existing)
    if (!record) {
      throw new Error('missing worker binding')
    }
    const ran = { model: 'gpt-6.2-sol', effort: 'medium' }
    record(ran)
    const exec = vi.spyOn(db.db, 'exec')
    record(ran)
    expect(exec).not.toHaveBeenCalledWith('BEGIN IMMEDIATE')
    const runtime = { source: 'admitted', ...ran }
    expect(await call('orchestration.workerShow', { dispatch: dispatchId })).toMatchObject({
      worker: { startOptions: { runtime } }
    })
    const payload = {
      taskId,
      dispatchId,
      outcome: 'succeeded',
      workerSettings: { runtime: { effort: 'high' } },
      'workerSettings.runtime.effort': 'high',
      'phase=done workerSettings.runtime.effort': 'high',
      a: { 'b workerSettings.runtime.effort': 'high' }
    }
    await call('orchestration.send', {
      from: 'term_worker',
      subject: 'Done',
      body: 'Completed',
      waitForLifecycleSettlement: true,
      type: 'worker_done',
      payload: JSON.stringify(payload)
    })
    const reports = db
      .getAllMessagesForHandle(`run:${activeRunId}`)
      .filter((m) => m.type === 'worker_done')
    expect(reports).toHaveLength(1)
    const stored = JSON.parse(reports[0].payload ?? '{}')
    expect(stored.workerSettings.runtime).toEqual(runtime)
    expect(Object.keys(stored)).not.toContain('workerSettings.runtime.effort')
    record({ effort: 'high' })
    expect(JSON.parse(db.getWorkerDispatch(dispatchId)!.start_options).runtime).toEqual(runtime)
  } finally {
    structuredWorkerIdentities.forget('term_worker')
    vi.restoreAllMocks()
    db.close()
  }
})
