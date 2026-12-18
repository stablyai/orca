import { OrcadChatUpdateAdapterRouter } from '../../../../runtime/agent-session/installation/orcad-chat-update-adapter-router'
import { TerminalUpdateAdmission } from '../../../../runtime/terminal/stop/terminal-update-admission'
import { bindOrcadStopTerminalAdmission } from '../../../../orcad/host-lifecycle/managed-stop/orcad-stop-terminal-admission'
import { claudeAndCodexAgents } from '../../providers/testing/structured-agent-session-adapter-router.test-fixture'
import { expect, it, vi } from 'vitest'
import type { AgentSessionIdleConfirmation } from '../../providers/structured-agent-session-adapter'
import { createCodexJournalTranslator } from '../../../../codex/structured/journal/codex-structured-journal-translation'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD,
  hostTestAttachParams,
  hostTestOperationId
} from './structured-agent-session-host-test-data.test-fixture'
import {
  createQueuedMessageTestRig,
  QUEUED_RIG_CALLER
} from './structured-agent-session-queued-message-rig.test-fixture'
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
      const goal = (status: 'active' | 'paused') =>
        translator!.handle({
          type: 'notification',
          sessionId: SESSION,
          threadId: THREAD,
          method: 'thread/goal/updated',
          params: {
            threadId: THREAD,
            goal: {
              objective: 'Finish the task',
              status,
              tokenBudget: null,
              tokensUsed: 0,
              timeUsedSeconds: 0,
              createdAt: 1,
              updatedAt: 2
            }
          },
          observedAt: NOW
        })
      expect(goal('active').accepted).toBe(true)
      expect(await events.written!()).toEqual({ ok: true })
      expect(await rig.host.chatSessionCounts.active()).toBe(1)
      expect(goal('paused').accepted).toBe(true)
      expect(await events.written!()).toEqual({ ok: true })
      await rig.host.serialize(SESSION, async () => {})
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

it('refuses a stale idle census if an earlier chat starts while another journal is read', async () => {
  const rig = await createQueuedMessageTestRig()
  const laterRead = Promise.withResolvers<void>()
  try {
    const { sessions } = rig.host.collaboratorsForTests()
    await eventually(() => expect(sessions.get(SESSION)?.child?.phase).toBe('ready'))
    const events = rig.providerEvents()
    const translator = createCodexJournalTranslator({
      sink: events,
      primaryThreadId: () => THREAD,
      sessionId: SESSION,
      now: () => NOW
    })
    try {
      const second = 'session-second-census'
      const attach = hostTestAttachParams(null, {
        envelope: {
          sessionId: second,
          clientOperationId: hostTestOperationId(),
          expectedRuntimeFence: null,
          payloadFingerprint: ''
        },
        providerHandle: { kind: 'codex', threadId: 'second-census-thread' }
      })
      expect(await rig.host.attach(QUEUED_RIG_CALLER, attach)).toMatchObject({ ok: true })
      await eventually(() => expect(sessions.get(second)?.child?.phase).toBe('ready'))
      expect(rig.host.chatSessionCounts.loaded()).toBe(2)
      await eventually(async () => expect(await rig.host.chatSessionCounts.active()).toBe(0))

      const firstJournal = sessions.get(SESSION)!.journal
      const secondJournal = sessions.get(second)!.journal
      const firstReadWork = firstJournal.readWork.bind(firstJournal)
      const secondReadWork = secondJournal.readWork.bind(secondJournal)
      const firstRead = Promise.withResolvers<void>()
      firstJournal.readWork = async (capture, operation, signal) => {
        const answer = await firstReadWork(capture, operation, signal)
        if (operation.kind === 'child-work') {
          firstRead.resolve()
        }
        return answer
      }
      secondJournal.readWork = async (capture, operation, signal) => {
        if (operation.kind === 'child-work') {
          await laterRead.promise
        }
        return secondReadWork(capture, operation, signal)
      }
      const counting = rig.host.chatSessionCounts.active()
      try {
        await firstRead.promise
        await new Promise<void>((resolve) => setImmediate(resolve))
        const admitted = translator.handle({
          type: 'notification',
          sessionId: SESSION,
          threadId: THREAD,
          method: 'turn/started',
          params: { threadId: THREAD, turn: { id: 'late-turn', status: 'inProgress' } },
          observedAt: NOW
        })
        expect(admitted.accepted).toBe(true)
        expect(await events.written!()).toEqual({ ok: true })
        laterRead.resolve()
        expect(await counting).toBeNull()
      } finally {
        laterRead.resolve()
        firstJournal.readWork = firstReadWork
        secondJournal.readWork = secondReadWork
        await counting
      }
      expect(await rig.host.chatSessionCounts.active()).toBe(1)
    } finally {
      translator.dispose()
    }
  } finally {
    await rig.dispose()
  }
})

it('does not deliver a new send to a kept provider after the final census closes admission', async () => {
  const admission = new TerminalUpdateAdmission()
  bindOrcadStopTerminalAdmission(admission)
  const rig = await createQueuedMessageTestRig({
    wrapAdapter: (scripted) =>
      new OrcadChatUpdateAdapterRouter(
        claudeAndCodexAgents({ ...scripted, supportsLocation: () => true }),
        async () => {}
      )
  })
  try {
    const first = await rig.workingSend()
    const input = rig.dispatch.mock.calls.find(([call]) => call.clientMessageId === first)![0]
    const fence = await admission.closeAndCount({ durationMs: 60_000 }, async () =>
      rig.host.chatSessionCounts.active()
    )
    expect(fence.settled).toBe(true)
    rig.dispatch.mockClear()
    const next = { ...input, clientMessageId: 'send-between-census-and-stop' }
    await expect(rig.adapter.dispatch(next)).rejects.toThrow('restarting for an update')
    expect(rig.dispatch).not.toHaveBeenCalled()
    admission.close(0)
    await rig.adapter.dispatch(next)
    expect(rig.dispatch).toHaveBeenCalledOnce()
  } finally {
    admission.close(0)
    await rig.dispose()
  }
})
