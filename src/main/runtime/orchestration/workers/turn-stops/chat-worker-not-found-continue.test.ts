import { afterEach, describe, expect, it, vi } from 'vitest'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import { observeWorker } from './worker-presence-report'
import {
  EXACT_404_WARNING,
  WORKER,
  createSupervisedHarness,
  disposeSupervisedHarnesses,
  translateAntigravityTurn
} from './chat-worker-not-found-continue.test-fixture'

afterEach(async () => {
  await disposeSupervisedHarnesses()
})

describe('supervised Antigravity NOT_FOUND (code 404) one-shot auto-continue', () => {
  it('continues once on exact NOT_FOUND (code 404), is idempotent per turn, and escalates a second 404 with autoContinueExhausted', async () => {
    const h = await createSupervisedHarness()
    const translated = translateAntigravityTurn([`\n${EXACT_404_WARNING}\n`])
    expect(translated.ending).toMatchObject({ state: 'completed', outcome: 'failure' })

    const first = await h.appendFailedTurn('turn-1', EXACT_404_WARNING)
    await escalateChatWorkerError(first.failure, h.deps)
    expect(await h.hostContinuations()).toHaveLength(1)
    await eventually(() =>
      expect(h.dispatchedTexts()).toEqual([NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE])
    )
    expect(h.coordinatorMail().map((m) => m.type)).toEqual(['status'])
    expect(JSON.parse(h.coordinatorMail()[0]!.payload!)).toMatchObject({ autoContinued: true })

    // Duplicate delivery for the same failed turn sends nothing extra.
    await escalateChatWorkerError(first.failure, h.deps)
    expect(await h.hostContinuations()).toHaveLength(1)
    expect(h.coordinatorMail()).toHaveLength(1)

    // Settle the auto-continue turn and hit a second 404 on the same dispatch.
    const [continued] = await h.hostContinuations()
    await h.rig.settleAccepted(continued!.clientMessageId, 'cont-1')
    const second = await h.appendFailedTurn('turn-2', EXACT_404_WARNING)
    await escalateChatWorkerError(second.failure, h.deps)

    expect(await h.hostContinuations()).toHaveLength(0)
    expect(h.coordinatorMail().map((m) => m.type)).toEqual(['status', 'escalation'])
    const escalation = h.coordinatorMail()[1]!
    expect(JSON.parse(escalation.payload!)).toMatchObject({ autoContinueExhausted: true })
    expect(escalation.body).toContain('already continued this worker once automatically')
  })

  it('cannot reset the one-shot cap when the first coordinator notice write fails', async () => {
    const h = await createSupervisedHarness()
    const first = await h.appendFailedTurn('turn-1', EXACT_404_WARNING)
    const insertSpy = vi.spyOn(h.db.messages, 'insertMessage').mockImplementation(() => {
      throw new Error('SQLITE_BUSY')
    })
    await escalateChatWorkerError(first.failure, h.deps)
    insertSpy.mockRestore()

    expect(await h.hostContinuations()).toHaveLength(1)
    expect(h.coordinatorMail()).toHaveLength(0)

    // A second 404 on the same dispatch still hits the deterministic per-dispatch ID cap.
    const [continued] = await h.hostContinuations()
    await h.rig.settleAccepted(continued!.clientMessageId, 'cont-1')
    const second = await h.appendFailedTurn('turn-2', EXACT_404_WARNING)
    await escalateChatWorkerError(second.failure, h.deps)

    expect(await h.hostContinuations()).toHaveLength(0)
    expect(h.coordinatorMail().map((m) => m.type)).toEqual(['escalation'])
    expect(JSON.parse(h.coordinatorMail()[0]!.payload!)).toMatchObject({
      autoContinueExhausted: true
    })
  })

  it('retains queued user input and delivers it once in order after the continuation completes', async () => {
    const h = await createSupervisedHarness()
    const openerId = await h.rig.workingSend()
    const q1 = await h.rig.send('follow-up 1', 'queue-if-active').result
    const q2 = await h.rig.send('follow-up 2', 'queue-if-active').result
    expect(q1.ok && 'queued' in q1.value).toBe(true)
    expect(q2.ok && 'queued' in q2.value).toBe(true)
    expect((await h.rig.drafts()).map((d) => d.state)).toEqual(['waiting', 'waiting'])

    await h.appendRunningTurn('turn-opener')
    await h.rig.settleAccepted(openerId, 'opener-1')
    const failed = await h.appendFailedTurn('turn-opener', EXACT_404_WARNING)
    await escalateChatWorkerError(failed.failure, h.deps)

    await eventually(() => expect(h.dispatchedTexts()).toHaveLength(2))
    expect(h.dispatchedTexts()[1]).toBe(NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE)
    expect((await h.rig.drafts()).map((d) => d.state)).toEqual(['waiting', 'waiting'])

    const [continued] = await h.hostContinuations()
    await h.rig.settleAccepted(continued!.clientMessageId, 'cont-1')
    await h.appendCompletedTurn('turn-continue')

    await eventually(() =>
      expect(h.dispatchedTexts()).toEqual([
        'work on this',
        NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
        'follow-up 1'
      ])
    )
    const firstQueuedId = q1.ok && 'queued' in q1.value ? q1.value.queued.messageId : ''
    const firstHandoff = await h.rig.handoffId(firstQueuedId)
    await h.rig.settleAccepted(firstHandoff, 'q1-1')
    await h.appendCompletedTurn('turn-q1')

    await eventually(() =>
      expect(h.dispatchedTexts()).toEqual([
        'work on this',
        NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE,
        'follow-up 1',
        'follow-up 2'
      ])
    )
  })

  it('vetoes inside admitting on dispatch settlement, escalates on runtimeFence change, and sends notice if worker transitions to working', async () => {
    const hVeto = await createSupervisedHarness()
    const fVeto = await hVeto.appendFailedTurn('turn-1', EXACT_404_WARNING)
    const realSendVeto = hVeto.host.send.bind(hVeto.host)
    hVeto.host.send = (caller, params) =>
      realSendVeto(caller, {
        ...params,
        admitting: () => {
          hVeto.db.dispatchCompletion.failDispatch(hVeto.dispatch!.id, 'stopped mid-admit')
          params.admitting?.()
        }
      })
    await escalateChatWorkerError(fVeto.failure, hVeto.deps)
    expect(await hVeto.hostContinuations()).toHaveLength(0)
    expect(hVeto.coordinatorMail()).toHaveLength(0)

    const hFence = await createSupervisedHarness()
    const fFence = await hFence.appendFailedTurn('turn-1', EXACT_404_WARNING)
    const realSendFence = hFence.host.send.bind(hFence.host)
    hFence.host.send = (caller, params) =>
      realSendFence(caller, {
        ...params,
        admitting: () => {
          const rec = hFence.store.getRecord(WORKER)!
          vi.spyOn(hFence.store, 'getRecord').mockReturnValueOnce({
            ...rec,
            lease: { ...rec.lease, runtimeFence: rec.lease.runtimeFence + 1 }
          })
          params.admitting?.()
        }
      })
    await escalateChatWorkerError(fFence.failure, hFence.deps)
    expect(await hFence.hostContinuations()).toHaveLength(0)
    expect(hFence.coordinatorMail().map((m) => m.type)).toEqual(['escalation'])

    const hWorking = await createSupervisedHarness()
    const fWorking = await hWorking.appendFailedTurn('turn-1', EXACT_404_WARNING)
    const realSendWorking = hWorking.host.send.bind(hWorking.host)
    hWorking.host.send = async (caller, params) => {
      const res = await realSendWorking(caller, params)
      observeWorker(
        hWorking.db,
        { kind: 'local', dispatch: hWorking.dispatch! },
        { presence: 'working', newTurn: true },
        hWorking.deps
      )
      return res
    }
    await escalateChatWorkerError(fWorking.failure, hWorking.deps)
    expect(await hWorking.hostContinuations()).toHaveLength(1)
    expect(hWorking.coordinatorMail().map((m) => m.type)).toEqual(['status'])
  })

  it('cancels admitted continuation before delivery if a context-only worker-stop commits mid-write', async () => {
    const h = await createSupervisedHarness()
    const failed = await h.appendFailedTurn('turn-1', EXACT_404_WARNING)
    const realSend = h.host.send.bind(h.host)
    h.host.send = (caller, params) =>
      realSend(caller, {
        ...params,
        admitted: async () => {
          h.db.workerStops.beginWorkerStop(h.dispatch!.id, 'rt-1')
          await params.admitted?.()
        }
      })
    await escalateChatWorkerError(failed.failure, h.deps)
    expect(await h.hostContinuations()).toHaveLength(0)
    expect(h.dispatchedTexts()).toHaveLength(0)
    expect(h.coordinatorMail()).toHaveLength(0)
  })
})
