import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { redactedMobilePushNotificationId } from '../mobile-push-delivery-policy'
import { MobileNotificationDismissalStore } from './mobile-notification-dismissal-store'

describe('MobileNotificationDismissalStore.reconcile', () => {
  const dirs: string[] = []

  afterEach(() => {
    for (const dir of dirs.splice(0)) {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reconciles both raw and redacted notification ids against dismissed deliveries', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-dismissal-store-'))
    dirs.push(dir)
    const store = new MobileNotificationDismissalStore(dir)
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
