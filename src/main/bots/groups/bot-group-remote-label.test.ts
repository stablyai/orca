import { describe, expect, it, vi } from 'vitest'
import type { BotGroupMessage } from '#shared/bots/groups/bot-group'
import { deliverPeerMail } from '../../runtime/orchestration/federation/peer-mail/peer-mail-delivery'
import { deliverRemoteAsks } from './bot-group-remote'
import type { BotGroupRuntime } from './bot-group-runtime'

vi.mock('../../runtime/orchestration/federation/peer-mail/peer-mail-delivery', () => ({
  deliverPeerMail: vi.fn(async () => {}),
  peerMailPairing: () => 'fingerprint',
  requirePeerMailServer: vi.fn(async () => ({ environmentId: 'env_s' }))
}))

describe('a room’s ask to a paired computer', () => {
  it.each([
    { name: 'Release room', senderKnown: true },
    { name: 'orca:items', senderKnown: false }
  ])('sends the room $name as known only under a name of its own', async (row) => {
    const message = {
      id: 'post_1',
      groupId: 'group_1',
      text: 'q',
      remoteAsks: [
        { requestId: `ask_${row.name}`, environmentId: 'env_s', botId: 'docs', state: 'sending' }
      ]
    }
    const groups = {
      queues: new Map(),
      changed: () => {},
      store: { get: () => ({ name: row.name }), message: () => undefined },
      runtime: {
        parts: {
          host: { readMachineName: () => 'Mac' },
          orchestration: {
            resolveOrchestrationWorkerServer: async () => ({ name: 'Box' }),
            getOrchestrationDb: () => ({ peerMail: { openHomePeerMailConversation: () => ({}) } })
          },
          mail: { ensureOrchestrationPeerMailRelay: () => {} }
        }
      }
    }

    await deliverRemoteAsks(
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handing an ask over reads only these.
      groups as unknown as BotGroupRuntime,
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: handing an ask over reads only these.
      message as unknown as BotGroupMessage,
      new Map([[`ask_${row.name}`, 'body']])
    )

    expect(vi.mocked(deliverPeerMail).mock.lastCall?.[3]).toMatchObject({
      senderLabel: `${row.name} on Mac`
    })
    expect(vi.mocked(deliverPeerMail).mock.lastCall?.[3].senderKnown).toBe(row.senderKnown)
  })
})
