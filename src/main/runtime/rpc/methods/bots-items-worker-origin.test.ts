import { describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { checkedWorkerOrigin } from './bots-items-worker-origin'

vi.mock('./bots-items-caller', () => ({
  itemsWriter: (sessionId: string) => ({ bot: { id: sessionId } })
}))

describe('worker-start --item', () => {
  it('starts a worker on another agent’s open item, never on a closed one', async () => {
    const store = BotItemsStore.open(':memory:')
    const actor = { kind: 'bot', botId: 'owner', chatId: 'owner-chat' } as const
    const add = (title: string) =>
      store.add(
        {
          ownerBotId: 'owner',
          chatId: 'owner-chat',
          source: { kind: 'home', title: null },
          title,
          status: 'working',
          links: []
        },
        actor
      ).uid
    const open = add('Open')
    const closed = add('Closed')
    store.close(closed, 'done', undefined, actor)
    const remote = {
      byNumber: async (n: number) => store.byNumber(n),
      get: async (uid: string) => store.get(uid),
      links: async (uid: string) => store.links(uid)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields of the context.
    const context = {
      orchestrationCaller: { sessionId: 'helper' },
      runtime: {
        bots: { assertEnabled: () => {} },
        // ctx_second follows up ctx_first.
        getOrchestrationDb: () => ({
          getDispatchContextById: (id: string) => ({
            follow_up_of_dispatch_id: id === 'ctx_second' ? 'ctx_first' : null
          })
        }),
        botItems: { store: () => remote, owningChat: () => ({ title: null }) }
      }
    } as unknown as Parameters<typeof checkedWorkerOrigin>[1]
    await expect(checkedWorkerOrigin('bot-item:1', context)).resolves.toMatchObject({
      origin: `bot-item:${open}`
    })
    await expect(checkedWorkerOrigin('bot-item:2', context)).rejects.toThrow(/is done/)
    // A full item refuses before the worker starts, as `item link` does.
    const refs = Array.from({ length: 999 }, (_, i) => ({ kind: 'url', ref: `u:${i}` }) as const)
    store.link(open, [...refs, { kind: 'dispatch', ref: 'ctx_first' }], actor)
    await expect(checkedWorkerOrigin('bot-item:1', context)).rejects.toThrow(
      'An item takes up to 1000 links.'
    )
    // A follow-up of a worker the item links adds no link, so a full item still takes it.
    await expect(checkedWorkerOrigin('bot-item:1', context, 'ctx_second')).resolves.toMatchObject({
      origin: `bot-item:${open}`
    })
    await expect(checkedWorkerOrigin('bot-item:1', context, 'ctx_other')).rejects.toThrow(
      'An item takes up to 1000 links.'
    )
    store.dispose()
  })

  it('names a Needs-you ask that keeps the item in Needs you', async () => {
    const store = BotItemsStore.open(':memory:')
    const actor = { kind: 'bot', botId: 'owner', chatId: 'owner-chat' } as const
    const add = (title: string) =>
      store.add(
        {
          ownerBotId: 'owner',
          chatId: 'owner-chat',
          source: { kind: 'home', title: null },
          title,
          status: 'working',
          links: []
        },
        actor
      ).uid
    const asking = add('Waiting on an answer')
    const plain = add('Needs you without a question')
    const asked = { questions: [{ prompt: 'Merge now?', options: [{ label: 'Yes' }] }] }
    store.set(asking, { status: 'needs_you', ask: asked }, actor)
    store.set(plain, { status: 'needs_you', comment: 'Have a look.' }, actor)
    const remote = {
      byNumber: async (n: number) => store.byNumber(n),
      get: async (uid: string) => store.get(uid),
      links: async (uid: string) => store.links(uid),
      viewRows: async (uids: readonly string[], withWaitingAsks = false) =>
        store.viewRows(uids, withWaitingAsks)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the check reads only these fields of the context.
    const context = {
      orchestrationCaller: { sessionId: 'owner' },
      runtime: {
        bots: { assertEnabled: () => {} },
        getOrchestrationDb: () => ({ getDispatchContextById: () => null }),
        botItems: { store: () => remote, owningChat: () => ({ title: null }) }
      }
    } as unknown as Parameters<typeof checkedWorkerOrigin>[1]
    const withAsk = await checkedWorkerOrigin(`bot-item:${asking}`, context)
    expect(withAsk.linkedItem.openQuestion).toMatch(/stays Needs you/)
    expect(withAsk.linkedItem.openQuestion).toContain('--status in-progress')
    const withoutAsk = await checkedWorkerOrigin(`bot-item:${plain}`, context)
    expect(withoutAsk.linkedItem.openQuestion).toBeUndefined()
    store.dispose()
  })
})
