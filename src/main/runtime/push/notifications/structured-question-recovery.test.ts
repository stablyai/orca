import { mkdtempSync, rmSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import { expect, it, vi } from 'vitest'
import { KeyedJsonRowCache } from '../../../sqlite/row-cache/keyed-json-row-cache'
import { agentSessionQuestionAttentionKey } from '../../../../shared/agent-session/view/agent-session-attention'
import {
  RuntimeMobileNotificationController,
  type MobileNotificationDismissEvent
} from './runtime-mobile-notification-controller'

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
  const events: MobileNotificationDismissEvent[] = []
  let stop: (() => void) | undefined
  try {
    original.configureDismissalStore(dir)
    for (const id of ['answered', 'skipped', 'deleted', 'open', 'rekey-delete']) {
      original.dispatch({
        type: 'notification',
        source: 'agent-task-complete',
        title: 'Fixture',
        body: 'Which view?',
        notificationId: agentSessionQuestionAttentionKey(old, id, 'q')
      })
    }
    original.dispatch({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Other host',
      body: 'Fixture',
      notificationId: agentSessionQuestionAttentionKey(old, 'foreign', 'q'),
      executionHost: 'runtime:other'
    })
    await original.closeDismissals()
    vi.spyOn(KeyedJsonRowCache.prototype, 'loadStreamed').mockReturnValueOnce({
      kind: 'unavailable',
      error: new Error('fixture dismissal history unavailable')
    })
    restarted.configureDismissalStore(dir)
    vi.restoreAllMocks()
    restarted.onDispatched((event) => {
      if (event.type === 'dismiss') {
        events.push(event)
      }
    })
    const entered = Promise.withResolvers<void>()
    const resume = Promise.withResolvers<void>()
    stop = restarted.recoverStructuredQuestions(async (id) => {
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
    // The committed deletion is recovered without another deletion callback.
    const flushing = restarted.flushDismissals()
    await entered.promise
    restarted.reconcileStructuredQuestionAttention(current, 'answered', null)
    resume.resolve()
    await flushing
    expect(events.map((event) => event.dismissedDelivery)).toEqual([
      {
        notificationId: 'agent-attention:local%00%00old:answered:question:q',
        notificationEpoch: original.getEpoch(),
        notificationSeq: 1
      },
      {
        notificationId: 'agent-attention:local%00%00old:skipped:question:q',
        notificationEpoch: original.getEpoch(),
        notificationSeq: 2
      },
      {
        notificationId: 'agent-attention:local%00%00old:deleted:question:q',
        notificationEpoch: original.getEpoch(),
        notificationSeq: 3
      }
    ])
    restarted.reconcileStructuredQuestionAttention(current, 'rekey-delete', null)
    expect(events.at(-1)?.dismissedDelivery).toEqual({
      notificationId: 'agent-attention:local%00%00old:rekey-delete:question:q',
      notificationEpoch: original.getEpoch(),
      notificationSeq: 5
    })
    expect(events).toHaveLength(4)
    restarted.reconcileStructuredQuestionAttention(current, 'open', null)
    expect(events.at(-1)?.dismissedDelivery?.notificationSeq).toBe(4)

    for (let index = 0; index < 20; index++) {
      restarted.dispatch({
        type: 'notification',
        source: 'agent-task-complete',
        title: 'Fixture',
        body: 'Which view?',
        notificationId: agentSessionQuestionAttentionKey(current, 'late-live', `q${index}`)
      })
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
    stop = restarted.recoverStructuredQuestions(async () => null)
    const batchFlush = restarted.flushDismissals()
    await betweenBatches.promise
    restarted.reconcileStructuredQuestionAttention(current, 'late-live', 'q19')
    await batchFlush
    expect(
      events.some(
        (event) => event.notificationId === 'agent-attention:local%00%00new:late-live:question:q19'
      )
    ).toBe(false)
    restarted.reconcileStructuredQuestionAttention(current, 'late-live', null)
    expect(events.at(-1)?.notificationId).toBe(
      'agent-attention:local%00%00new:late-live:question:q19'
    )
  } finally {
    vi.restoreAllMocks()
    stop?.()
    await original.closeDismissals()
    await restarted.closeDismissals()
    rmSync(dir, { recursive: true, force: true })
  }
})
