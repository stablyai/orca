import { expect, it, vi } from 'vitest'
import {
  createWorkerReleaseFixture,
  workerPaneKey,
  workerIncarnation
} from '../worker/release/worker-release.test-fixture'
import { bindWorkerRuntime } from '../../../../orchestration/workers/launch/worker-runtime'
import type { WorkerTokenBinding } from '../../../../../native-chat/agent-session-wire/observations/worker-token-usage'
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
    const binding: WorkerTokenBinding = {}
    const record = bindWorkerRuntime(sessionId, existing, binding)
    if (!record) {
      throw new Error('missing worker binding')
    }
    const ran = { model: 'gpt-6.2-sol', effort: 'medium' }
    const runtime = { source: 'admitted', ...ran }
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    try {
      const execute = db.db.exec.bind(db.db)
      let attempts = 0
      const exec = vi.spyOn(db.db, 'exec').mockImplementation((sql) => {
        if (sql === 'BEGIN IMMEDIATE' && ++attempts === 1) {
          expect(db.db.pragma('busy_timeout', { simple: true })).toBe(0)
          throw new Error('database is locked')
        }
        execute(sql)
      })
      record()
      vi.advanceTimersByTime(0)
      expect(exec).not.toHaveBeenCalled()
      record({ effort: 'low' })
      record(ran)
      const owner = vi.spyOn(db, 'getActiveDispatchMailboxOwners')
      bindWorkerRuntime(sessionId, existing)?.(ran)
      expect(owner).toHaveBeenCalledTimes(1)
      expect(exec).not.toHaveBeenCalled()
      vi.advanceTimersByTime(0)
      expect(attempts).toBe(1)
      expect(db.db.pragma('busy_timeout', { simple: true })).toBe(5000)
      expect(JSON.parse(db.getWorkerDispatch(dispatchId)!.start_options).runtime).toEqual(runtime)
      vi.advanceTimersByTime(100)
      expect(attempts).toBe(2)
      expect(JSON.parse(db.getWorkerDispatch(dispatchId)!.start_options).runtime).toEqual(runtime)
      exec.mockClear()
      record(ran)
      vi.advanceTimersByTime(100)
      expect(owner).toHaveBeenCalledTimes(1)
      expect(exec).not.toHaveBeenCalled()
      exec.mockRestore()
      owner.mockRestore()
    } finally {
      vi.useRealTimers()
    }
    expect(await call('orchestration.workerShow', { dispatch: dispatchId })).toMatchObject({
      worker: { startOptions: { runtime } }
    })
    const finalRuntime = { ...runtime, effort: 'low' }
    record(finalRuntime)
    const total = { inputTokens: 1100, cachedInputTokens: 400, outputTokens: 130 }
    const last = { inputTokens: 100, cachedInputTokens: 40, outputTokens: 30 }
    binding.current?.observeCumulative(total, {
      inputTokens: 0,
      cachedInputTokens: 0,
      outputTokens: 0
    })
    binding.current?.observeCumulative(total, last)
    bindWorkerRuntime(sessionId, existing, binding)
    binding.current?.observeCumulative(total, last)
    binding.current?.observeCumulative(
      { inputTokens: 1150, cachedInputTokens: 420, outputTokens: 140 },
      { inputTokens: 50, cachedInputTokens: 20, outputTokens: 10 }
    )
    const payload = {
      taskId,
      dispatchId,
      outcome: 'succeeded',
      workerSettings: { runtime: { effort: 'high' } },
      workerUsage: { tokens: { totalTokens: 99999 }, accountQuota: { fake: true } },
      'workerUsage.tokens.totalTokens': 99999,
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
    expect(stored.workerSettings.runtime).toEqual(finalRuntime)
    expect(stored.workerUsage).toEqual({
      tokens: { inputTokens: 150, cachedInputTokens: 60, outputTokens: 40, totalTokens: 190 }
    })
    expect(Object.keys(stored)).not.toContain('workerUsage.tokens.totalTokens')
    bindWorkerRuntime(sessionId, existing, binding)
    expect(binding.current).toBeUndefined()
    expect(Object.keys(stored)).not.toContain('workerSettings.runtime.effort')
    record({ effort: 'high' })
    expect(JSON.parse(db.getWorkerDispatch(dispatchId)!.start_options).runtime).toEqual(
      finalRuntime
    )
  } finally {
    structuredWorkerIdentities.forget('term_worker')
    vi.restoreAllMocks()
    db.close()
  }
})
