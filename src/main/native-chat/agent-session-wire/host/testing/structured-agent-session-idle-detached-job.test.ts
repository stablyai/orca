import { expect, it } from 'vitest'
import { createCodexJournalTranslator } from '../../../../codex/structured/journal/codex-structured-journal-translation'
import type { ProviderDetachedJobs } from '../../../../provider-process/provider-detached-jobs'
import {
  HOST_TEST_NOW as NOW,
  HOST_TEST_SESSION as SESSION,
  HOST_TEST_THREAD as THREAD
} from './structured-agent-session-host-test-data.test-fixture'
import { createQueuedMessageTestRig } from './structured-agent-session-queued-message-rig.test-fixture'
import { eventually } from './structured-agent-session-queued-message-rig-provider.test-fixture'

const IDLE_MS = 30 * 60_000

it('holds automatic stops while a job the agent left behind runs, and never a person’s close', async () => {
  let now = NOW
  let jobs: ProviderDetachedJobs = 'running'
  const rig = await createQueuedMessageTestRig({
    now: () => now,
    restartable: true,
    idleSweep: { intervalMs: 60 * 60_000, idleMs: () => IDLE_MS },
    hostDeps: { readDetachedJobs: async () => jobs }
  })
  try {
    const { sessions, lifetime } = rig.host.collaboratorsForTests()
    const running = () => sessions.get(SESSION)?.child?.phase === 'ready'
    await eventually(() => expect(running()).toBe(true))

    now += IDLE_MS + 1
    await lifetime.idleSweep.tick()
    await rig.host.releaseIdleSession(SESSION)
    expect(running()).toBe(true)

    jobs = 'none'
    now += IDLE_MS + 1
    await lifetime.idleSweep.tick()
    expect(running()).toBe(false)

    jobs = 'running'
    await rig.workingSend()
    await eventually(() => expect(running()).toBe(true))
    await rig.host.close(SESSION, 'user-close')
    expect(running()).toBe(false)
  } finally {
    await rig.dispose()
  }
})

it('keeps a child when voice starts after the idle confirmation', async () => {
  let now = NOW
  let voiceActive = false
  let startVoiceDuringConfirmation = false
  const rig = await createQueuedMessageTestRig({
    now: () => now,
    restartable: true,
    idleSweep: { intervalMs: 60 * 60_000, idleMs: () => IDLE_MS },
    hostDeps: { readDetachedJobs: async () => 'none' },
    wrapAdapter: (scripted) => ({
      ...scripted,
      hasActiveVoice: () => voiceActive,
      confirmIdle: async () => {
        const answer = voiceActive ? 'busy' : 'idle'
        if (startVoiceDuringConfirmation) {
          voiceActive = true
        }
        return answer
      }
    })
  })
  let translator: ReturnType<typeof createCodexJournalTranslator> | undefined
  try {
    const { host } = rig
    const { sessions, lifetime, runtimeState, conversationDelivery } = host.collaboratorsForTests()
    const running = () => sessions.get(SESSION)?.child?.phase === 'ready'
    await eventually(() => expect(running()).toBe(true))
    const events = rig.providerEvents()
    translator = createCodexJournalTranslator({
      sink: events,
      primaryThreadId: () => THREAD,
      sessionId: SESSION,
      now: () => now
    })
    await rig.settleAccepted(await rig.workingSend(), 'voice-precondition')
    for (const [method, status] of [
      ['turn/started', 'inProgress'],
      ['turn/completed', 'completed']
    ]) {
      translator.handle({
        type: 'notification',
        sessionId: SESSION,
        threadId: THREAD,
        method,
        params: { threadId: THREAD, turn: { id: 'turn-voice-precondition', status } },
        observedAt: now
      })
    }
    expect(await events.written!()).toEqual({ ok: true })
    await host.flushStreamedEvents(SESSION)
    await conversationDelivery.loop.wake(SESSION)
    await eventually(async () => {
      expect(runtimeState.hasDeliveryWork(SESSION)).toBe(false)
      expect((await host.currentWork(SESSION))?.working()).toBe(false)
    })
    startVoiceDuringConfirmation = true
    now += IDLE_MS + 1
    await lifetime.idleSweep.tick()
    expect(voiceActive).toBe(true)
    expect(running()).toBe(true)
    startVoiceDuringConfirmation = false
    voiceActive = false
    now += IDLE_MS + 1
    await lifetime.idleSweep.tick()
    expect(running()).toBe(false)
  } finally {
    translator?.dispose()
    await rig.dispose()
  }
})
