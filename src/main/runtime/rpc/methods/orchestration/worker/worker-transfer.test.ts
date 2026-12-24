import { describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { BotItemsStore } from '../../../../../bots/bot-items-store'
import { moveWithItems } from './worker-transfer'

const DESTINATION = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b02')
const BOT = { id: 'bot', name: 'Bot' }

describe('moving a worker with its Items', () => {
  it('puts each Item back with its chat and source when the worker move fails', async () => {
    const store = BotItemsStore.open(':memory:')
    const { uid } = store.add(
      {
        ownerBotId: BOT.id,
        chatId: 'side-chat',
        source: { kind: 'thread', title: 'Release thread' },
        title: 'Ship it',
        status: 'working',
        links: []
      },
      { kind: 'bot', botId: BOT.id, chatId: 'side-chat' }
    )
    const runtime = {
      botItems: {
        chatRootOf: (id: string) => id,
        chatSource: () => ({ kind: 'home', title: 'Home Chat' }),
        changed: () => {}
      }
    }
    let ownerDuringMove: string | undefined

    await expect(
      moveWithItems(
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only these runtime fields are read.
        runtime as never,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only id and name are read.
        BOT as never,
        DESTINATION,
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the local store answers these calls synchronously.
        { store: store as never, items: [store.get(uid)!], dispatchIds: [] },
        () => {
          ownerDuringMove = store.get(uid)!.chatId
          throw new Error('worker move refused')
        }
      )
    ).rejects.toThrow('worker move refused')

    expect(ownerDuringMove).toBe(DESTINATION)
    expect(store.get(uid)).toMatchObject({
      chatId: 'side-chat',
      source: { kind: 'thread', title: 'Release thread' }
    })
    store.dispose()
  })
})
