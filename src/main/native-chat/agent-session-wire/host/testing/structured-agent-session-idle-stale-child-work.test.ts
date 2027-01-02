import { expect, it } from 'vitest'
import { createCodexJournalTranslator } from '../../../../codex/structured/journal/codex-structured-journal-translation'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const IDLE_MS = 30 * 60_000

it('keeps an agent for a full idle window after a sweep settles its stale child work', async () => {
  let now = NOW
  const rig = await createQueuedMessageTestRig({
    now: () => now,
    idleSweep: { intervalMs: 60 * 60_000, idleMs: () => IDLE_MS }
  })
  const translator = createCodexJournalTranslator({
    sink: rig.providerEvents(),
    primaryThreadId: () => THREAD,
    sessionId: SESSION,
    now: () => now
  })
  try {
    await rig.settleAccepted(await rig.workingSend(), 'run')
    for (const [method, status] of [
      ['turn/started', 'inProgress'],
      ['turn/completed', 'completed']
    ]) {
      translator.handle({
        type: 'notification',
        sessionId: SESSION,
        threadId: THREAD,
        method,
        params: { threadId: THREAD, turn: { id: 'turn-run', status } },
        observedAt: now
      })
    }
    expect(await rig.providerEvents().written!()).toEqual({ ok: true })

    const { sessions, lifetime, runtimeState } = rig.host.collaboratorsForTests()
    // A delivery still finishing after its receipt correctly keeps the agent.
    await eventually(() => expect(runtimeState.hasDeliveryWork(SESSION)).toBe(false))
    const child = sessions.get(SESSION)!.child!
    let staleWork = true
    rig.adapter.reconcileStaleChildWork = () => {
      const settled = staleWork
      staleWork = false
      return settled
    }

    now += IDLE_MS + 1
    await lifetime.idleSweep.tick()
    expect(staleWork).toBe(false)
    expect(sessions.get(SESSION)?.child).toBe(child)
    expect(child.close).toBeUndefined()

    now += IDLE_MS - 1
    await lifetime.idleSweep.tick()
    expect(sessions.get(SESSION)?.child).toBe(child)

    now += 1
    await lifetime.idleSweep.tick()
    expect(sessions.get(SESSION)?.child).toBeUndefined()
  } finally {
    translator.dispose()
    await rig.dispose()
  }
})
