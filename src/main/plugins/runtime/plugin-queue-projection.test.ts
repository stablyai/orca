import { expect, it } from 'vitest'
import type { QueuedMessageRow } from '../../native-chat/agent-session-journal/queued-messages/queued-message-table'
import { projectPluginQueue } from './plugin-queue-projection'

it('shows only waiting personal text and strips attachment paths and command metadata', () => {
  const queued: QueuedMessageRow = {
    messageId: 'user-input',
    position: 1,
    body: {
      kind: 'message',
      role: 'user',
      blocks: [
        { type: 'text', text: 'Review this\n@"/tmp/private brief.txt"' },
        { type: 'image-ref', path: 'private/diagram.png' }
      ],
      command: { name: 'review', instructions: 'private instructions' }
    },
    state: 'waiting',
    fingerprint: 'private-fingerprint',
    returnedReason: null,
    returnedRejection: null,
    holdReason: null,
    consumedAs: null,
    queuedAt: { epoch: 'epoch', sequence: 7 },
    enqueuedAt: 1770000000000
  }
  const snapshot = projectPluginQueue([
    queued,
    { ...queued, messageId: 'sent', state: 'dispatched' },
    { ...queued, messageId: 'failed', state: 'returned' },
    { ...queued, messageId: 'background', unattended: true },
    {
      ...queued,
      messageId: 'foreign',
      body: { ...queued.body, typedBy: { by: 'device', deviceId: 'other', own: false } }
    },
    {
      ...queued,
      messageId: 'connector',
      body: {
        ...queued.body,
        connectorDelivery: {
          account: 'account',
          conversation: { source: 'slack', externalId: 'thread' },
          deliveryId: 'delivery'
        }
      }
    },
    {
      ...queued,
      messageId: 'mail',
      body: { ...queued.body, from: { kind: 'agent', senders: [], orchestration: null } }
    }
  ])
  expect(snapshot).toEqual({
    messages: [
      {
        messageId: 'user-input',
        text: 'Review this',
        textTruncated: false,
        enqueuedAt: 1770000000000
      }
    ],
    totalCount: 1,
    truncated: false
  })
})
