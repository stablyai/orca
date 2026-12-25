import { applyDismissalEvent } from './mobile-notification-dismissal-entries'
import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import type { AgentSessionStatusSummary } from '../../../../shared/agent-session/agent-session-wire'
import { createNotificationStreamFilter } from '../../rpc/methods/notifications/notification-stream-policy'
import { getDefaultNotificationSettings } from '../../../../shared/notifications/notification-settings-defaults'
import { createStructuredAttentionMobileDelivery } from '../../agent-session/lifecycle/structured-agent-session-mobile-attention'
import { KeyedJsonRowCache as RowCache } from '../../../sqlite/row-cache/keyed-json-row-cache'
import { agentSessionQuestionAttentionKey } from '../../../../shared/agent-session/view/agent-session-attention'
import { RuntimeMobileNotificationController } from './runtime-mobile-notification-controller'

it('recovers original question deliveries after unread history, rekey, and an interrupted deletion', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'orca-question-recovery-'))
  const old = {
    executionHostId: 'local',
    workspaceId: 'old',
    workspaceKind: 'folder',
    wslDistro: null
  } as const
  const current = { ...old, workspaceId: 'new' }
  const original = new RuntimeMobileNotificationController()
  const restarted = new RuntimeMobileNotificationController()
  const events = () => restarted.getMissedSince(0).filter((event) => event.type === 'dismiss')
  try {
    const notification = {
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Fixture',
      body: ''
    } as const
    const alert = (notificationId: string) => ({ ...notification, notificationId })
    original.configureDismissalStore(dir)
    for (const id of ['answered', 'skipped', 'deleted', 'open', 'rekey-delete']) {
      original.dispatch(alert(agentSessionQuestionAttentionKey(old, id, 'q')))
    }
    original.dispatch({
      ...alert(agentSessionQuestionAttentionKey(old, 'foreign', 'q')),
      executionHost: 'runtime:other'
    })
    await original.closeDismissals()
    vi.spyOn(RowCache.prototype, 'loadStreamed').mockReturnValueOnce({
      kind: 'unavailable',
      error: new Error('fixture dismissal history unavailable')
    })
    restarted.configureDismissalStore(dir)
    vi.restoreAllMocks()
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    restarted.recoverStructuredQuestions(async (id) => {
      if (id === 'answered') {
        entered.resolve()
        await resume.promise
      }
      return id === 'rekey-delete'
        ? undefined
        : id === 'deleted'
          ? null
          : {
              scope: current,
              questionId: id === 'open' ? 'q' : null
            }
    })
    restarted.reconcileStructuredQuestionAttention(current, 'answered', null)
    restarted.reconcileStructuredQuestionAttention(current, 'skipped', null)
    const flushing = restarted.flushDismissals()
    await entered.promise
    restarted.reconcileStructuredQuestionAttention(current, 'answered', null)
    resume.resolve()
    await flushing
    expect(
      events().map(({ dismissedDelivery: d }) => [
        d?.notificationId,
        d?.notificationEpoch,
        d?.notificationSeq
      ])
    ).toEqual([
      ['agent-attention:local%00%00old:answered:question:q', original.getEpoch(), 1],
      ['agent-attention:local%00%00old:skipped:question:q', original.getEpoch(), 2],
      ['agent-attention:local%00%00old:deleted:question:q', original.getEpoch(), 3]
    ])
    restarted.reconcileStructuredQuestionAttention(current, 'rekey-delete', null)
    expect(events().at(-1)?.dismissedDelivery).toEqual({
      notificationId: 'agent-attention:local%00%00old:rekey-delete:question:q',
      notificationEpoch: original.getEpoch(),
      notificationSeq: 5
    })
    expect(events()).toHaveLength(4)
    restarted.reconcileStructuredQuestionAttention(current, 'open', null)
    expect(events().at(-1)?.dismissedDelivery?.notificationSeq).toBe(4)
    for (let index = 0; index < 20; index++) {
      restarted.dispatch(alert(agentSessionQuestionAttentionKey(current, 'late-live', `q${index}`)))
    }
    const betweenBatches = Promise.withResolvers<void>()
    restarted.onDispatched((event) => {
      if (
        event.type === 'dismiss' &&
        event.notificationId === 'agent-attention:local%00%00new:late-live:question:q15'
      ) {
        betweenBatches.resolve()
      }
    })
    restarted.recoverStructuredQuestions(async () => null)
    const batchFlush = restarted.flushDismissals()
    await betweenBatches.promise
    restarted.reconcileStructuredQuestionAttention(current, 'late-live', 'q19')
    await batchFlush
    expect(
      events().some(
        (event) => event.notificationId === 'agent-attention:local%00%00new:late-live:question:q19'
      )
    ).toBe(false)
    restarted.reconcileStructuredQuestionAttention(current, 'late-live', null)
    expect(events().at(-1)?.notificationId).toBe(
      'agent-attention:local%00%00new:late-live:question:q19'
    )
    let blocked = true
    let active: string | null = null
    let muted = false
    const published: Parameters<RuntimeMobileNotificationController['dispatch']>[0][] = []
    const socketFilter = createNotificationStreamFilter()
    restarted.onDispatched((event) => {
      if (event.type === 'notification') {
        published.push(event)
      }
    })
    const patch = RowCache.prototype.patch
    vi.spyOn(RowCache.prototype, 'patch').mockImplementation(function (this: RowCache, ...args) {
      if (blocked) {
        throw new Error('fixture write failure')
      }
      return patch.apply(this, args)
    })
    const reader = async () => ({ scope: current, questionId: active })
    const detach = restarted.recoverStructuredQuestions(reader)
    const open = () =>
      createStructuredAttentionMobileDelivery({
        readNotificationSettings: getDefaultNotificationSettings,
        now: () => 100,
        readWorkspaceLabels: () => ({}),
        isMuted: () => muted,
        readOrchestration: () => undefined,
        dispatch: restarted.dispatch.bind(restarted),
        reconcile: restarted.reconcileStructuredPromptAttention.bind(restarted),
        reconcileQuestion: restarted.reconcileStructuredQuestionAttention
      })
    const observe = (delivery: ReturnType<typeof open>, id: string | null, replay = false) => {
      active = id
      const summary: AgentSessionStatusSummary = {
        sessionId: 'retry',
        workspaceId: 'new',
        agent: 'codex',
        status: 'working',
        latestPrompt: 'PRIVATE USER INPUT',
        updatedAt: 100,
        ...(id
          ? { awaitsAnswer: true, awaitsQuestion: { itemId: id, text: 'PRIVATE QUESTION' } }
          : {})
      }
      delivery.observeStatus(summary, current, { replay })
    }
    const q1 = 'agent-attention:local%00%00new:retry:question:q1'
    const q3 = 'agent-attention:local%00%00new:retry:question:q3'
    const delivery = open()
    observe(delivery, 'q1')
    observe(delivery, 'q1')
    expect(published).toHaveLength(0)
    restarted.recoverStructuredQuestions(async () => ({ scope: current, questionId: active }))
    detach()
    const detachCurrent = restarted.recoverStructuredQuestions(reader)
    detachCurrent()
    restarted.recoverStructuredQuestions(reader)
    blocked = false
    await restarted.flushDismissals()
    expect(published.filter(socketFilter).map((e) => e.notificationId)).toEqual([q1])
    blocked = true
    observe(delivery, 'q2')
    observe(delivery, 'q3')
    blocked = false
    await restarted.flushDismissals()
    expect(published.filter(socketFilter).map((e) => e.notificationId)).toEqual([q1, q3])
    observe(open(), 'q3', true)
    blocked = true
    observe(delivery, 'q4')
    observe(delivery, null)
    blocked = false
    await restarted.flushDismissals()
    blocked = true
    observe(delivery, 'q5')
    muted = true
    blocked = false
    await restarted.flushDismissals()
    expect(published).toHaveLength(2)
    muted = false
    observe(delivery, 'healthy')
    expect(published).toHaveLength(3)
    expect(JSON.stringify(published)).not.toContain('PRIVATE')
    const event = { ...alert(q1), notificationEpoch: 'fixture', notificationSeq: 1 }
    const history = Array.from({ length: 4096 }, (_, i) => ({
      ...event,
      notificationId: `blocking-${i}`,
      dismissedThrough: -1,
      expiresAt: 1000
    }))
    expect(applyDismissalEvent(history, event, 0)).toEqual(history)
  } finally {
    vi.restoreAllMocks()
    await original.closeDismissals()
    await restarted.closeDismissals()
    rmSync(dir, { recursive: true, force: true })
  }
})
