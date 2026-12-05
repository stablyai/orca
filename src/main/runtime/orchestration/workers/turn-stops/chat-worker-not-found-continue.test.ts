import { afterEach, describe, expect, it, vi } from 'vitest'
import { NATIVE_CHAT_USAGE_LIMIT_CONTINUE_MESSAGE } from '../../../../../shared/native-chat/transcript/continuation/native-chat-usage-limit-cut'
import { eventually } from '../../../../native-chat/agent-session-wire/host/testing/structured-agent-session-queued-message-rig-provider.test-fixture'
import { escalateChatWorkerError } from './chat-worker-error-escalation'
import { observeWorker } from './worker-presence-report'
import {
  COORDINATOR,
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
    const insertSpy = vi.spyOn(h.db, 'insertMessage').mockImplementation(() => {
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

  it('recovers a single transient coordinator-notice write failure automatically without a second failure delivery', async () => {
    const h = await createSupervisedHarness()
    const first = await h.appendFailedTurn('turn-1', EXACT_404_WARNING)
    const insertSpy = vi.spyOn(h.db, 'insertMessage').mockImplementationOnce(() => {
      throw new Error('SQLITE_BUSY')
    })
    await escalateChatWorkerError(first.failure, h.deps)
    insertSpy.mockRestore()

    expect(await h.hostContinuations()).toHaveLength(1)
    expect(h.coordinatorMail().map((m) => m.type)).toEqual(['status'])
  })

  it('never replenishes the cap after a manual resume and long no-output wait', async () => {
    const h = await createSupervisedHarness()
    const first = await h.appendFailedTurn('turn-1', EXACT_404_WARNING)
    await escalateChatWorkerError(first.failure, h.deps)
    const [continued] = await h.hostContinuations()
    await h.rig.settleAccepted(continued!.clientMessageId, 'cont-1')

    // Manual resume + 4 hours of silence on the same dispatch.
    const manual = await h.rig.send('manual guidance after resume').result
    expect(manual.ok).toBe(true)
    if (manual.ok && 'submission' in manual.value) {
      await h.rig.settleAccepted(manual.value.clientMessageId, 'manual-1')
    }
    h.advanceClock(4 * 60 * 60 * 1_000)

    const later = await h.appendFailedTurn('turn-2', EXACT_404_WARNING)
    await escalateChatWorkerError(later.failure, h.deps)

    expect(await h.hostContinuations()).toHaveLength(0)
    expect(h.coordinatorMail().map((m) => m.type)).toEqual(['status', 'escalation'])
    expect(JSON.parse(h.coordinatorMail()[1]!.payload!)).toMatchObject({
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

  it('withdraws auto-continue if unpaused owed coordinator mail is already queued ahead of it', async () => {
    const h = await createSupervisedHarness({
      queuedAgentMessageOwed: () => 'owed'
    })
    await h.enqueueQueuedCoordinatorMail('coordinator follow-up')
    const failed = await h.appendFailedTurn('turn-1', EXACT_404_WARNING)
    await escalateChatWorkerError(failed.failure, h.deps)

    expect(await h.hostContinuations()).toHaveLength(0)
    expect(h.coordinatorMail()).toHaveLength(0)
  })

  it('escalates instead of swallowing 404 when queued coordinator mail is stale, unless a newer turn completed', async () => {
    let returnStale = false
    const h = await createSupervisedHarness({
      queuedAgentMessageOwed: () => (returnStale ? 'stale' : 'unavailable')
    })
    await h.enqueueQueuedCoordinatorMail('stale coordinator mail')
    const failed = await h.appendFailedTurn('turn-1', EXACT_404_WARNING)
    const realSend = h.host.send.bind(h.host)
    h.host.send = (caller, params) =>
      realSend(caller, {
        ...params,
        admitting: () => {
          params.admitting?.()
          returnStale = true
        }
      })
    await escalateChatWorkerError(failed.failure, h.deps)
    expect(await h.hostContinuations()).toHaveLength(0)
    expect(h.coordinatorMail().map((m) => m.type)).toEqual(['escalation'])

    // When a newer turn also completed, supersede cleanly instead of escalating.
    let staleWithNewer = false
    const h2 = await createSupervisedHarness({
      queuedAgentMessageOwed: () => (staleWithNewer ? 'stale' : 'unavailable')
    })
    await h2.enqueueQueuedCoordinatorMail('stale mail')
    const failed2 = await h2.appendFailedTurn('turn-1', EXACT_404_WARNING)
    await h2.appendCompletedTurn('turn-2')
    staleWithNewer = true
    await escalateChatWorkerError(failed2.failure, h2.deps)
    expect(await h2.hostContinuations()).toHaveLength(0)
    expect(h2.coordinatorMail()).toHaveLength(0)
  })

  it('sends nothing when worker moved on, dispatch settled/stopped, person stopped, or chat closed', async () => {
    const hNewer = await createSupervisedHarness()
    const older = await hNewer.appendFailedTurn('turn-1', EXACT_404_WARNING)
    await hNewer.appendCompletedTurn('turn-2')
    await escalateChatWorkerError(older.failure, hNewer.deps)
    expect(await hNewer.hostContinuations()).toHaveLength(0)
    expect(hNewer.coordinatorMail()).toHaveLength(0)

    const hSettled = await createSupervisedHarness()
    const fSettled = await hSettled.appendFailedTurn('turn-1', EXACT_404_WARNING)
    hSettled.db.failDispatch(hSettled.dispatch!.id, 'stopped')
    await escalateChatWorkerError(fSettled.failure, hSettled.deps)
    expect(await hSettled.hostContinuations()).toHaveLength(0)

    const hStopped = await createSupervisedHarness()
    await hStopped.appendRunningTurn('turn-1')
    expect(await hStopped.rig.stop()).toMatchObject({ ok: true })
    const fStopped = await hStopped.appendFailedTurn('turn-1', EXACT_404_WARNING)
    await escalateChatWorkerError(fStopped.failure, hStopped.deps)
    expect(await hStopped.hostContinuations()).toHaveLength(0)
    expect(hStopped.coordinatorMail()).toHaveLength(0)

    const hClosed = await createSupervisedHarness()
    const fClosed = await hClosed.appendFailedTurn('turn-1', EXACT_404_WARNING)
    await hClosed.store.setSessionTabVisibility(WORKER, false)
    await escalateChatWorkerError(fClosed.failure, hClosed.deps)
    expect(await hClosed.hostContinuations()).toHaveLength(0)
    expect(hClosed.coordinatorMail()).toHaveLength(0)
  })

  it('still continues a coordinator-resumed turn after a prior-turn user stop', async () => {
    const h = await createSupervisedHarness()
    await h.appendRunningTurn('turn-0')
    expect(await h.rig.stop()).toMatchObject({ ok: true })
    h.advanceClock(10)
    const resumed = await h.rig.send('coordinator resume', undefined, {
      internal: true,
      from: h.coordinatorMailSource()
    }).result
    expect(resumed.ok).toBe(true)
    if (resumed.ok && 'submission' in resumed.value) {
      await h.rig.settleAccepted(resumed.value.clientMessageId, 'resumed-1')
    }
    const failed = await h.appendFailedTurn('turn-after-stop', EXACT_404_WARNING)
    await escalateChatWorkerError(failed.failure, h.deps)
    expect(await h.hostContinuations()).toHaveLength(1)
    expect(h.coordinatorMail().map((m) => m.type)).toEqual(['status'])
  })

  it('vetoes inside admitting on dispatch settlement, escalates on runtimeFence change, and sends notice if worker transitions to working', async () => {
    const hVeto = await createSupervisedHarness()
    const fVeto = await hVeto.appendFailedTurn('turn-1', EXACT_404_WARNING)
    const realSendVeto = hVeto.host.send.bind(hVeto.host)
    hVeto.host.send = (caller, params) =>
      realSendVeto(caller, {
        ...params,
        admitting: () => {
          hVeto.db.failDispatch(hVeto.dispatch!.id, 'stopped mid-admit')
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

  it('never continues human chats, non-404 errors, other 404 wording, multi-line details, or other agents', async () => {
    const hHuman = await createSupervisedHarness({ supervised: false })
    const fHuman = await hHuman.appendFailedTurn('turn-1', EXACT_404_WARNING)
    await escalateChatWorkerError(fHuman.failure, hHuman.deps)
    expect(await hHuman.hostContinuations()).toHaveLength(0)

    const hClaude = await createSupervisedHarness({ agent: 'claude' })
    const fClaude = await hClaude.appendFailedTurn('turn-1', EXACT_404_WARNING)
    await escalateChatWorkerError(fClaude.failure, hClaude.deps)
    expect(await hClaude.hostContinuations()).toHaveLength(0)
    expect(hClaude.coordinatorMail().map((m) => m.type)).toEqual(['escalation'])

    const hVariants = await createSupervisedHarness()
    for (const [index, variant] of [
      { text: '\u26a0 INTERNAL (code 500): Internal error.' },
      { text: '\u26a0 NOT_FOUND (code 404): Model not found.' },
      { text: EXACT_404_WARNING, detail: 'extra provider trace' }
    ].entries()) {
      const f = await hVariants.appendFailedTurn(`turn-${index}`, variant.text, variant.detail)
      await escalateChatWorkerError(f.failure, hVariants.deps)
    }
    expect(await hVariants.hostContinuations()).toHaveLength(0)
    expect(hVariants.coordinatorMail().every((m) => m.type === 'escalation')).toBe(true)

    const normal = translateAntigravityTurn([`Note: ${EXACT_404_WARNING}`])
    expect(normal.ending).toMatchObject({ state: 'completed', outcome: 'success' })
    expect(COORDINATOR).not.toBe(WORKER)
  })

  it('does not let an open draft editor ahead of coordinator mail wedge continuation', async () => {
    const h = await createSupervisedHarness({
      queuedAgentMessageOwed: () => 'owed'
    })
    await h.appendRunningTurn('turn-1')
    const draft = await h.rig.send('personal draft being edited', 'queue-if-active').result
    expect(draft.ok && 'queued' in draft.value).toBe(true)
    const draftId = draft.ok && 'queued' in draft.value ? draft.value.queued.messageId : ''
    const card = await h.journal.queuedMessages.get(draftId)
    expect(card).not.toBeNull()
    await h.journal.queuedMessages.editLeases.acquire(
      { callerKey: 'client-1', editId: 'edit-1' },
      { messageId: draftId, fingerprint: card!.fingerprint }
    )
    const mail = await h.rig.send('coordinator mail behind edit-held draft', 'queue-if-active', {
      internal: true,
      from: h.coordinatorMailSource()
    }).result
    expect(mail.ok && 'queued' in mail.value).toBe(true)

    const failed = await h.appendFailedTurn('turn-1', EXACT_404_WARNING)
    await escalateChatWorkerError(failed.failure, h.deps)

    expect(await h.hostContinuations()).toHaveLength(1)
    expect(h.coordinatorMail().map((m) => m.type)).toEqual(['status'])
  })

  it('cancels admitted continuation before delivery if a context-only worker-stop commits mid-write', async () => {
    const h = await createSupervisedHarness()
    const failed = await h.appendFailedTurn('turn-1', EXACT_404_WARNING)
    const realSend = h.host.send.bind(h.host)
    h.host.send = (caller, params) =>
      realSend(caller, {
        ...params,
        admitted: async () => {
          h.db.beginWorkerStop(h.dispatch!.id, 'rt-1')
          await params.admitted?.()
        }
      })
    await escalateChatWorkerError(failed.failure, h.deps)
    expect(await h.hostContinuations()).toHaveLength(0)
    expect(h.dispatchedTexts()).toHaveLength(0)
    expect(h.coordinatorMail()).toHaveLength(0)
  })

  it('does not escalate an exhausted-budget 404 when the chat is closed or Chat-Stopped', async () => {
    const h = await createSupervisedHarness()
    const f1 = await h.appendFailedTurn('turn-1', EXACT_404_WARNING)
    await escalateChatWorkerError(f1.failure, h.deps)
    const [continued] = await h.hostContinuations()
    await h.rig.settleAccepted(continued!.clientMessageId, 'cont-1')

    await h.appendRunningTurn('turn-2')
    expect(await h.rig.stop()).toMatchObject({ ok: true })
    const f2 = await h.appendFailedTurn('turn-2', EXACT_404_WARNING)
    await h.store.setSessionTabVisibility(WORKER, false)
    await escalateChatWorkerError(f2.failure, h.deps)
    await h.store.setSessionTabVisibility(WORKER, true)
    await escalateChatWorkerError(f2.failure, h.deps)
    expect(h.coordinatorMail().map((m) => m.type)).toEqual(['status'])
  })
})
