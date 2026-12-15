import { describe, expect, it } from 'vitest'
import type { PushDelivery } from '../../delivery/push-delivery-message.js'
import { fcmMessageBody } from './fcm-client.js'

const prompt = {
  promptId: 'term:pty-1:0123456789abcdef0123',
  options: [{ optionId: 'allow', label: 'Allow', role: 'approve' as const }]
}

function delivery(orca: Partial<PushDelivery['orca']>): PushDelivery {
  return {
    expiresAt: 10_000_000,
    registrationId: 'reg',
    hostFingerprint: 'host',
    title: 't',
    body: 'b',
    collapseId: 'c',
    orca: {
      hostFingerprint: 'host',
      notificationSeq: 1,
      notificationEpoch: 'e',
      source: 'agent',
      agentState: 'waiting',
      ...orca
    }
  }
}

function dataOf(d: PushDelivery): Record<string, string> {
  const body = fcmMessageBody({ delivery: d, token: 'tok', channelId: 'ch', now: 0 })
  return JSON.parse(body).message.data
}

describe('fcmMessageBody categoryId', () => {
  it('attaches the Allow/Deny category when the alert carries a prompt', () => {
    expect(dataOf(delivery({ category: 'orca.prompt', prompt })).categoryId).toBe('orca.prompt')
  })

  it('omits the category when it has no prompt to answer', () => {
    expect(dataOf(delivery({ category: 'orca.prompt' }))).not.toHaveProperty('categoryId')
  })

  it('omits the category on dismiss messages', () => {
    const data = dataOf(delivery({ kind: 'dismiss', category: 'orca.prompt', prompt }))
    expect(data).not.toHaveProperty('categoryId')
  })
})
