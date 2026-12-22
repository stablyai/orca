import { expect, it } from 'vitest'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import type { BotGroup } from '../../shared/bots/bot-group'
import { botGroupPeerLine } from '../../shared/bots/bot-group-peer-line'
import { sendBotGroupMessage } from './bot-group-delivery'
import { readBotGroup } from './bot-group-read'
import { handOffGroupMentions } from './bot-group-mention-handoffs'
import { reserveGroupMailTurn } from './bot-group-peer-requests'
import type { BotGroupRuntime } from './bot-group-runtime'
import { BotGroupStore } from './bot-group-store'

it('keeps one reserved owner on retry and keeps peer input out of the room answers', async () => {
  const db = new OrchestrationDb(':memory:')
  try {
    const store = new BotGroupStore(db)
    const bots = [
      {
        id: 'release',
        name: 'Release',
        hostId: 'local',
        agent: 'claude',
        avatar: null,
        paused: false
      },
      { id: 'test', name: 'Test', hostId: 'local', agent: 'claude', avatar: null, paused: false }
    ]
    const runtime = {
      getOrchestrationDb: () => db,
      bots: { list: () => bots, assertEnabled: () => {} },
      ensureStructuredAgentSessionHost: async () => {
        throw new Error('No agent in this test')
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Only the store and dispatch boundary are used.
    const groups = {
      store,
      runtime,
      changed: () => {},
      deliveries: new Set(),
      queues: new Map(),
      mailTurnChecks: new Map()
    } as unknown as BotGroupRuntime
    const room: BotGroup = {
      id: 'room',
      name: 'Crew',
      hostId: 'local',
      folder: 'crew',
      folderWorkspaceId: 'room-home',
      createdAt: 0,
      revision: 1,
      members: [
        { botId: 'release', sessionId: 'bot-group-member-release' },
        { botId: 'test', sessionId: 'bot-group-member-test' }
      ],
      replyMode: { kind: 'mentions' },
      responsibility: {
        topics: [{ botId: 'release', text: 'release' }],
        fallbackBotId: 'test'
      }
    }
    store.put(room)
    const input = {
      groupId: room.id,
      revision: room.revision,
      messageId: '00000000-0000-4000-8000-000000000001',
      text: 'Is the release ready?'
    }
    const post = await sendBotGroupMessage(groups, input)
    expect(post.turns.map((turn) => turn.botId)).toEqual(['release'])
    const [owner] = post.turns
    bots[0].paused = true
    store.put({ ...room, revision: 2 })
    const retry = await sendBotGroupMessage(groups, input)
    expect(retry.turns.map((turn) => turn.operationId)).toEqual([owner.operationId])
    bots[0].paused = false

    // An accidental mention in the owner's prose cannot reserve a second public turn.
    const reply = 'Ask @Test about the build.'
    await handOffGroupMentions(groups, post, owner, { full: reply, saved: reply })
    expect(store.messages(room.id).map((message) => message.id)).toEqual([post.id])

    const peerSession = 'bot-group-member-test'
    const request = db.admitBotRequest({
      rootKey: post.id,
      fromBotId: 'release',
      toBotId: 'test',
      purpose: 'question',
      depth: 1,
      record: JSON.stringify({
        group: {
          id: room.id,
          rootRequestId: post.id,
          rootSequence: post.sequence,
          sourceSessionId: owner.sessionId,
          targetSessionId: peerSession
        }
      }),
      message: {
        id: 'peer-input',
        from: `orca_session_id:${owner.sessionId}`,
        to: `orca_session_id:${peerSession}`,
        subject: 'Did the build pass?',
        type: 'question'
      }
    })
    if (request.kind !== 'sent') {
      throw new Error('The new request was already present')
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: Reservation reads only the notice's session, operation and mail ids.
    reserveGroupMailTurn(groups, {
      sessionId: peerSession,
      operationId: 'peer-turn',
      body: {
        from: {
          orchestration: { message: 'mail-notice', messages: [{ messageId: request.message.id }] }
        }
      }
    } as never)
    const peer = store.operationMessage('peer-turn')!
    store.update({
      ...peer,
      turns: peer.turns.map((turn) => ({ ...turn, reply: 'Internal result' }))
    })
    const [original, handoff] = readBotGroup(groups, room.id).messages
    expect(original.turns.map((turn) => turn.botId)).toEqual(['release'])
    expect(handoff.turns).toEqual([])
    expect(botGroupPeerLine(handoff)).toEqual({ kind: 'asked', from: 'Release', to: 'Test' })
  } finally {
    db.close()
  }
})
