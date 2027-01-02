import { describe, expect, it } from 'vitest'
import type { PushNotification } from '@orca-cloud/push-contract/send-messages'
import { buildPushDelivery, collapseIdFor, threadIdFor } from './push-delivery-message.js'
import { fcmMessageBody } from '../providers/fcm/fcm-client.js'
import { ApnsClient, apnsBody } from '../providers/apns/apns-client.js'

function makeNotification(overrides: Partial<PushNotification> = {}): PushNotification {
  return {
    title: 'Bot finished',
    body: 'Turn completed',
    notificationId: 'agent-attention:scope:session:turn:1',
    notificationSeq: 1,
    notificationEpoch: 'epoch-1',
    source: 'agent-attention',
    agentState: 'done',
    worktreeId: 'wt-1',
    paneKey: 'pane-1',
    executionHost: 'host-a',
    ...overrides
  }
}

describe('threadIdFor and per-thread coalescing', () => {
  it('keeps collapseId unique per turn while sharing threadId for the same thread', () => {
    const turn1 = makeNotification({
      notificationId: 'agent-attention:scope:session:turn:1',
      notificationSeq: 1
    })
    const turn2 = makeNotification({
      notificationId: 'agent-attention:scope:session:turn:2',
      notificationSeq: 2
    })

    expect(collapseIdFor(turn1, 'fp-1')).not.toBe(collapseIdFor(turn2, 'fp-1'))
    expect(threadIdFor(turn1, 'fp-1')).toBe(threadIdFor(turn2, 'fp-1'))
  })

  it('produces distinct threadIds for different panes, worktrees, executionHosts, and hosts', () => {
    const base = makeNotification()
    expect(threadIdFor(base, 'fp-1')).not.toBe(
      threadIdFor(makeNotification({ paneKey: 'pane-2' }), 'fp-1')
    )
    expect(threadIdFor(base, 'fp-1')).not.toBe(
      threadIdFor(makeNotification({ worktreeId: 'wt-2' }), 'fp-1')
    )
    expect(threadIdFor(base, 'fp-1')).not.toBe(
      threadIdFor(makeNotification({ executionHost: 'host-b' }), 'fp-1')
    )
    expect(threadIdFor(base, 'fp-1')).not.toBe(threadIdFor(base, 'fp-2'))
  })

  it('falls back to worktree scope without paneKey and hostFingerprint when redacted', () => {
    const worktreeOnly = makeNotification({ paneKey: undefined })
    const redacted = makeNotification({ paneKey: undefined, worktreeId: undefined })

    expect(threadIdFor(worktreeOnly, 'fp-1')).not.toBe('fp-1')
    expect(threadIdFor(worktreeOnly, 'fp-1')).not.toBe(threadIdFor(makeNotification(), 'fp-1'))
    expect(threadIdFor(redacted, 'fp-1')).toBe('fp-1')
  })

  it('uses threadId for FCM tag while keeping per-delivery notification identity', () => {
    const delivery = buildPushDelivery({
      expiresAt: Date.now() + 60_000,
      registrationId: 'reg-1',
      hostFingerprint: 'fp-1',
      notification: makeNotification()
    })
    const parsed = JSON.parse(
      fcmMessageBody({ delivery, token: 'tok-1', channelId: 'orca-default', now: 0 })
    ) as { message: { data: Record<string, string> } }

    expect(parsed.message.data.tag).toBe(delivery.threadId)
    expect(parsed.message.data.tag).not.toBe(delivery.collapseId)
    expect(parsed.message.data.notificationId).toBe('agent-attention:scope:session:turn:1')
    expect(parsed.message.data.notificationEpoch).toBe('epoch-1')
    expect(parsed.message.data.notificationSeq).toBe('1')
  })

  it('uses threadId for APNs thread-id and apns-collapse-id while preserving orca metadata', async () => {
    const delivery = buildPushDelivery({
      expiresAt: 100_000,
      registrationId: 'reg-1',
      hostFingerprint: 'fp-1',
      notification: makeNotification()
    })
    const parsedBody = JSON.parse(apnsBody(delivery)) as {
      aps: { 'thread-id': string }
      orca: { notificationId: string; notificationEpoch: string; notificationSeq: number }
    }
    expect(parsedBody.aps['thread-id']).toBe(delivery.threadId)
    expect(parsedBody.orca.notificationId).toBe('agent-attention:scope:session:turn:1')
    expect(parsedBody.orca.notificationEpoch).toBe('epoch-1')
    expect(parsedBody.orca.notificationSeq).toBe(1)

    let capturedHeaders: Record<string, string> | undefined
    const client = new ApnsClient({
      topic: 'ai.stably.orca',
      providerToken: () => 'jwt',
      now: () => 1_000,
      transport: async (request) => {
        capturedHeaders = request.headers
        return { status: 200, body: '' }
      }
    })
    const outcome = await client.send(delivery, { token: 'dev-1', apnsEnvironment: 'production' })
    expect(outcome.status).toBe('sent')
    expect(capturedHeaders?.['apns-collapse-id']).toBe(delivery.threadId)
    expect(capturedHeaders?.['apns-collapse-id']).not.toBe(delivery.collapseId)
  })
})
