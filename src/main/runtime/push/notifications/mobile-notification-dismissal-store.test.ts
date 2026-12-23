import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { agentSessionQuestionAttentionKey } from '../../../../shared/agent-session/view/agent-session-attention'
import { KeyedJsonRowCache } from '../../../sqlite/row-cache/keyed-json-row-cache'
import { redactedMobilePushNotificationId } from '../mobile-push-delivery-policy'
import { DISMISSAL_LIMIT, dismissalRows } from './mobile-notification-dismissal-entries'
import { MobileNotificationDismissalStore } from './mobile-notification-dismissal-store'

const dirs: string[] = []

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const dir of dirs.splice(0)) {
    rmSync(dir, { recursive: true, force: true })
  }
})

function tempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix))
  dirs.push(dir)
  return dir
}

describe('MobileNotificationDismissalStore.reconcile', () => {
  it('reconciles both raw and redacted notification ids against dismissed deliveries', async () => {
    const store = new MobileNotificationDismissalStore(tempDir('orca-dismissal-store-'))
    const rawId = 'agent:repo-1%3A%3A%2FUsers%2Falice%2Fsecret-repo:pane-1:1767225600000'
    const redactedId = redactedMobilePushNotificationId(rawId)
    const otherRedactedId = redactedMobilePushNotificationId('agent:other:pane-2:1')

    store.record({
      type: 'notification',
      source: 'agent-task-complete',
      title: 'Done',
      body: 'Agent finished',
      notificationId: rawId,
      notificationEpoch: 'epoch-1',
      notificationSeq: 4
    })
    store.record({
      type: 'dismiss',
      notificationId: rawId,
      notificationEpoch: 'epoch-1',
      notificationSeq: 5
    })

    const reconciled = store.reconcile([
      { notificationId: rawId, notificationEpoch: 'epoch-1', notificationSeq: 4 },
      { notificationId: redactedId, notificationEpoch: 'epoch-1', notificationSeq: 4 },
      { notificationId: redactedId, notificationEpoch: 'epoch-1', notificationSeq: 6 },
      { notificationId: otherRedactedId, notificationEpoch: 'epoch-1', notificationSeq: 4 }
    ])

    expect(reconciled).toEqual([
      { notificationId: rawId, notificationEpoch: 'epoch-1', notificationSeq: 4 },
      { notificationId: redactedId, notificationEpoch: 'epoch-1', notificationSeq: 4 }
    ])

    await store.close()
  })
})

describe('MobileNotificationDismissalStore question index', () => {
  const scope = {
    executionHostId: 'local',
    workspaceId: 'ws-1',
    workspaceKind: 'folder',
    wslDistro: null
  } as const
  const base = {
    type: 'notification',
    source: 'agent-task-complete',
    title: 'Orca',
    body: ''
  } as const

  it('stays consistent across dismiss, re-notify, hydration recovery, expiry, and capacity eviction', async () => {
    vi.useFakeTimers({ toFake: ['Date'], now: 1_000_000 })
    const dir = tempDir('orca-dismissal-store-index-')
    const s1q1 = agentSessionQuestionAttentionKey(scope, 's1', 'q1')
    const s1q2 = agentSessionQuestionAttentionKey(scope, 's1', 'q2')
    const s2q1 = agentSessionQuestionAttentionKey(scope, 's2', 'q1')
    const foreignId = agentSessionQuestionAttentionKey(scope, 's1', 'foreign')

    const store = new MobileNotificationDismissalStore(dir)
    store.record({ ...base, notificationId: s1q1, notificationEpoch: 'e1', notificationSeq: 1 })
    store.record({
      ...base,
      notificationId: foreignId,
      notificationEpoch: 'e1',
      notificationSeq: 2,
      executionHost: 'runtime:other'
    })
    store.record({ ...base, notificationId: s2q1, notificationEpoch: 'e1', notificationSeq: 3 })

    // Targeted dismissal drops s1q1; re-notifying at a higher seq re-indexes it; untargeted dismiss retires all epochs.
    store.record({
      type: 'dismiss',
      notificationId: s1q1,
      notificationEpoch: 'e1',
      notificationSeq: 4,
      dismissedDelivery: { notificationId: s1q1, notificationEpoch: 'e1', notificationSeq: 1 }
    })
    expect(store.liveQuestionDeliveriesForSession('s1')).toEqual([])
    expect(store.liveQuestionDeliveriesForSession('s2')).toEqual([
      { notificationId: s2q1, notificationEpoch: 'e1', notificationSeq: 3 }
    ])
    store.record({ ...base, notificationId: s1q1, notificationEpoch: 'e1', notificationSeq: 5 })
    expect(store.liveQuestionDeliveriesForSession('s1')).toEqual([
      { notificationId: s1q1, notificationEpoch: 'e1', notificationSeq: 5 }
    ])
    store.record({
      type: 'dismiss',
      notificationId: s1q1,
      notificationEpoch: 'e2',
      notificationSeq: 1
    })
    expect(store.liveQuestionDeliveriesForSession('s1')).toEqual([])
    await store.close()

    // Unread-history recovery merges pending question records with persisted rows, and expiry hides stale entries.
    vi.spyOn(KeyedJsonRowCache.prototype, 'loadStreamed').mockReturnValueOnce({
      kind: 'unavailable',
      error: new Error('fixture unavailable')
    })
    const recovered = new MobileNotificationDismissalStore(dir)
    vi.restoreAllMocks()
    recovered.record({ ...base, notificationId: s1q2, notificationEpoch: 'e3', notificationSeq: 1 })
    await recovered.flush()
    expect([...recovered.liveQuestionDeliveriesBySession().keys()]).toEqual(['s2', 's1'])
    expect([...recovered.liveQuestionDeliveriesBySession(new Set(['s1'])).keys()]).toEqual(['s1'])
    vi.setSystemTime(1_000_000 + 7 * 86400_000 + 1)
    expect(recovered.liveQuestionDeliveriesForSession('s1')).toEqual([])
    expect(recovered.liveQuestionDeliveriesBySession().size).toBe(0)
    await recovered.close()

    // Overflow at DISMISSAL_LIMIT evicts the oldest question first and drops arriving questions when full of non-questions.
    const fullDir = tempDir('orca-dismissal-store-full-')
    const now = Date.now()
    const cache = new KeyedJsonRowCache(join(fullDir, 'mobile-notification-dismissals.db'), {
      schemaVersion: 1,
      legacyPath: join(fullDir, 'mobile-notification-dismissals.json')
    })
    cache.write(
      dismissalRows([
        {
          notificationId: s1q1,
          notificationEpoch: 'e1',
          notificationSeq: 1,
          dismissedThrough: -1,
          expiresAt: now + 7 * 86400_000
        },
        ...Array.from({ length: DISMISSAL_LIMIT - 1 }, (_, i) => ({
          notificationId: `blocking-${i}`,
          notificationEpoch: 'e1',
          notificationSeq: i + 2,
          dismissedThrough: -1,
          expiresAt: now + 7 * 86400_000
        }))
      ])
    )
    cache.close()

    const fullStore = new MobileNotificationDismissalStore(fullDir)
    expect(fullStore.liveQuestionDeliveriesForSession('s1')).toEqual([
      { notificationId: s1q1, notificationEpoch: 'e1', notificationSeq: 1 }
    ])
    fullStore.record({
      ...base,
      notificationId: 'blocking-overflow',
      notificationEpoch: 'e1',
      notificationSeq: DISMISSAL_LIMIT + 1
    })
    expect(fullStore.liveQuestionDeliveriesForSession('s1')).toEqual([])
    fullStore.record({
      ...base,
      notificationId: s2q1,
      notificationEpoch: 'e1',
      notificationSeq: DISMISSAL_LIMIT + 2
    })
    expect(fullStore.liveQuestionDeliveriesForSession('s2')).toEqual([])
    await fullStore.close()
  })
})
