import { expect, it, vi } from 'vitest'
import type { AgentSessionIdleConfirmation } from '../../providers/structured-agent-session-adapter'
import { createCodexJournalTranslator } from '../../../../codex/structured/journal/codex-structured-journal-translation'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

for (const committed of [false, true]) {
  it(`keeps a finished run's agent when the next turn ${committed ? 'commits' : 'arrives'} during early release`, async () => {
    let injected = false
    const rig = await createQueuedMessageTestRig()
    let translator: ReturnType<typeof createCodexJournalTranslator> | undefined
    try {
      const { sessions } = rig.host.collaboratorsForTests()
      await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
      const events = rig.providerEvents()
      translator = createCodexJournalTranslator({
        sink: events,
        primaryThreadId: () => THREAD,
        sessionId: SESSION,
        now: () => NOW
      })
      const turn = (id: string, completed = false) =>
        translator!.handle({
          type: 'notification',
          sessionId: SESSION,
          threadId: THREAD,
          method: completed ? 'turn/completed' : 'turn/started',
          params: {
            threadId: THREAD,
            turn: { id, status: completed ? 'completed' : 'inProgress' }
          },
          observedAt: NOW
        })
      const run = await rig.workingSend()
      await rig.settleAccepted(run, 'completed-run')
      turn('turn-completed-run')
      turn('turn-completed-run', true)
      expect(await events.written!()).toEqual({ ok: true })
      expect((await rig.host.currentWork(SESSION))?.working()).toBe(false)
      // A terminal journal event still queues a delivery check; let it finish before counting idle.
      await rig.host.serialize(SESSION, async () => {})
      expect(rig.host.chatSessionCounts.loaded()).toBe(1)
      expect(await rig.host.chatSessionCounts.active()).toBe(0)
      const child = sessions.get(SESSION)!.child!
      const journal = sessions.get(SESSION)!.journal
      const readWork = journal.readWork.bind(journal)
      let workReads = 0
      journal.readWork = async (capture, operation, signal) => {
        const answer = await readWork(capture, operation, signal)
        if (operation.kind === 'child-work' && ++workReads === 2) {
          injected = true
          // The next provider turn reaches the real translator/sink while the last SQL answer is in flight.
          const admitted = turn('provider-wakeup')
          expect(admitted.accepted).toBe(true)
          if (committed) {
            expect(await events.written!()).toEqual({ ok: true })
          }
        }
        return answer
      }

      await rig.host.releaseIdleSession(SESSION)
      expect(injected).toBe(true)
      expect(sessions.get(SESSION)?.child).toBe(child)
      expect(child.close).toBeUndefined()
      expect(await events.written!()).toEqual({ ok: true })
      expect((await rig.host.currentWork(SESSION))?.working()).toBe(true)
      expect(await rig.host.chatSessionCounts.active()).toBe(1)

      turn('provider-wakeup', true)
      expect(await events.written!()).toEqual({ ok: true })
      await rig.host.releaseIdleSession(SESSION)
      expect(sessions.get(SESSION)?.child).toBeUndefined()
    } finally {
      translator?.dispose()
      await rig.dispose()
    }
  })
}

it('closes the conversation when the agent exits while early release confirms idle', async () => {
  let exitDuringConfirm: (() => Promise<void>) | undefined
  const rig = await createQueuedMessageTestRig({
    wrapAdapter: (scripted) => ({
      ...scripted,
      confirmIdle: async (): Promise<AgentSessionIdleConfirmation> => {
        await exitDuringConfirm?.()
        return 'idle'
      }
    })
  })
  try {
    const { sessions } = rig.host.collaboratorsForTests()
    await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
    const run = await rig.workingSend()
    await rig.settleAccepted(run, 'completed-run')
    const session = sessions.get(SESSION)!
    const { fence, generation } = session.child!
    const closeJournal = vi.spyOn(session.journal, 'close')
    exitDuringConfirm = async () => {
      await rig.host.handleAdapterEvent({
        type: 'ended',
        sessionId: SESSION,
        fence,
        acquisitionGeneration: generation!,
        cause: 'unexpected-exit',
        reason: 'the agent exited while idle was confirmed'
      })
      expect(session.child).toBeNull()
    }

    await rig.host.releaseIdleSession(SESSION)
    expect(closeJournal).toHaveBeenCalledTimes(1)
    expect(sessions.get(SESSION)).toBeUndefined()
  } finally {
    await rig.dispose()
  }
})
