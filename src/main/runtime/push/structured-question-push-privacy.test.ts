import { expect, it } from 'vitest'
import { PushDispatcher } from './push-dispatcher'
import type { PushSendNotification } from './push-gateway-client'

it('keeps question gateway alerts generic with the same retirement ID across privacy modes', () => {
  const sent: PushSendNotification[] = []
  const pushRegistration = { registrationId: 'fixture', expiresAt: Date.now() + 60_000, filter: {} }
  const devices = [{ deviceId: 'phone', pushRegistration }]
  const options = {
    registry: { listDevices: () => devices, setPushRegistration: () => true },
    client: {
      send: async ({ notification }: { notification: PushSendNotification }) => {
        sent.push(notification)
        return {
          ok: true as const,
          results: [{ registrationId: 'fixture', status: 'queued' as const }]
        }
      }
    }
  }
  const notificationId = 'agent-attention:private-folder:session:question:q'
  const identity = { notificationId, notificationEpoch: 'fixture-epoch', notificationSeq: 1 }
  new PushDispatcher({ ...options, deliveryMode: 'full' }).enqueue({
    ...identity,
    type: 'notification',
    source: 'agent-task-complete',
    agentState: 'blocked',
    title: 'PRIVATE WORKSPACE',
    body: 'PRIVATE QUESTION?',
    worktreeId: 'private-folder',
    paneKey: 'private-chat'
  })
  expect(sent[0]).toEqual({
    ...identity,
    notificationId: 'redacted:03e46bc70f1f8ea38f29f611cca3a26a28e2d9bc13375f33ed8c592ed0083f07',
    expiresAt: expect.any(Number),
    source: 'agent-task-complete',
    agentState: 'needs-input',
    title: 'Orca',
    body: 'An agent needs your attention. Open Orca to view.'
  })
  for (const deliveryMode of ['full', 'redacted'] as const) {
    new PushDispatcher({ ...options, deliveryMode }).enqueue({ ...identity, type: 'dismiss' })
    expect(sent.at(-1)?.notificationId).toBe(sent[0].notificationId)
  }
  new PushDispatcher({ ...options, deliveryMode: 'disabled' }).enqueue({
    ...identity,
    type: 'dismiss'
  })
  expect(sent).toHaveLength(3)
})
