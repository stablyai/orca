import { describe, expect, it, vi } from 'vitest'
import { createSlackInboxBridge, type SlackBridgeDeps } from './inbox-bridge'

const reply = {
  type: 'thread-reply',
  eventId: 'E1',
  userId: 'U1',
  channelId: 'C1',
  threadTs: '1.0',
  text: 'go ahead'
} as const

function bridge(sendMessage: SlackBridgeDeps['sendMessage']) {
  return createSlackInboxBridge({
    allowedUserIds: ['U1'],
    tickets: async () => [],
    sendMessage,
    threadTarget: () => ({ to: 'architect', ticket: 'ET-1' })
  })
}

describe('slack inbox bridge', () => {
  it('sends a redelivered event once, and again only after a failed send', async () => {
    const send = vi.fn<SlackBridgeDeps['sendMessage']>().mockResolvedValue({ id: '1' })
    send.mockRejectedValueOnce(new Error('down'))
    const subject = bridge(send)
    await expect(subject.handle(reply)).rejects.toThrow('down')
    await Promise.all([subject.handle(reply), subject.handle(reply)])
    expect(send).toHaveBeenCalledTimes(2)
    expect(send).toHaveBeenLastCalledWith({
      to: 'architect',
      ticket: 'ET-1',
      text: 'Slack U1: go ahead'
    })
  })

  it('relays nothing for an unlisted user', async () => {
    const send = vi.fn<SlackBridgeDeps['sendMessage']>()
    await bridge(send).handle({ ...reply, userId: 'U2' })
    expect(send).not.toHaveBeenCalled()
  })
})
