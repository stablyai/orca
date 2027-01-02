import { expect, it, onTestFinished, vi } from 'vitest'
import { formatOrcaSessionAddress } from '#shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import { ChatWorkerModelWait } from '../../../../../orchestration/workers/turn-stops/chat-worker-model-wait'
import { listedFallbackWorker, movedTo } from './worker-agent-fallback-move.test-fixture'

const SESSION = testOrcaSessionId('8b1f4d72-3c5e-4a96-b7d0-1e2f3a4b5c6d')

it.each([
  ['moves a chat worker still silent as its move runs', false],
  [
    'keeps a chat worker whose planned sleep starts before its move, and moves it if silent 10 minutes after',
    true
  ]
])('%s', async (_name, sleeps) => {
  const { fixture, deps, start } = listedFallbackWorker()
  onTestFinished(() => {
    fixture.db.close()
    vi.restoreAllMocks()
  })
  const first = await start()
  fixture.db.db
    .prepare('UPDATE dispatch_contexts SET assignee_handle = ? WHERE id = ?')
    .run(formatOrcaSessionAddress(SESSION), first.dispatchId)
  const clock = { now: Date.UTC(2026, 0, 1), sleepingUntil: 0 }
  vi.spyOn(Date, 'now').mockImplementation(() => clock.now)
  const timer: { due: number; run?: () => void } = { due: 0 }
  const watch = new ChatWorkerModelWait(
    { ...deps, chatSleepingUntil: () => clock.sleepingUntil },
    { observe: () => () => {} },
    (run, delay) => {
      Object.assign(timer, { run, due: clock.now + delay })
      return () => {}
    },
    () => clock.now
  )
  const advance = (minutes: number) => {
    const end = clock.now + minutes * 60_000
    while (timer.run && timer.due <= end) {
      clock.now = timer.due
      const { run } = timer
      timer.run = undefined
      run()
    }
    clock.now = end
  }
  const reports = () =>
    fixture.db.runDeliveries
      .getUnreadRunMailbox(fixture.activeRunId, 100, ['escalation'])
      .filter((mail) => mail.subject === 'Worker has made no progress')
  onTestFinished(() => watch.dispose())
  watch.observe(SESSION, 'working')
  advance(10)
  if (sleeps) {
    // The report handed the move over, which has not run yet.
    clock.sleepingUntil = clock.now + 30 * 60_000
    await vi.waitFor(() => expect(reports()).toHaveLength(1))
    await new Promise((resolve) => setImmediate(resolve))
    expect(fixture.db.workerDispatches.getWorkerDispatch(first.dispatchId)?.state).not.toBe(
      'stopped'
    )
    advance(39)
    await new Promise((resolve) => setImmediate(resolve))
    expect(fixture.db.dispatches.getDispatchContext(first.taskId)?.id).toBe(first.dispatchId)
    advance(1)
  }
  expect(await movedTo(fixture, first)).toMatchObject({
    agent: 'claude',
    agentFallback: { trigger: 'hung' }
  })
  expect(reports()).toHaveLength(sleeps ? 1 : 0)
})
