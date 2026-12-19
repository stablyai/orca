import { addItem } from './bots-items-add'
import { routeNativeChatHref } from '../../../../shared/native-chat/file-access/native-chat-href-routing'
import { describe, expect, it, vi } from 'vitest'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { BOT_ITEMS_WRITE_METHODS } from './bots-items-write-methods'
import type * as WriteSupport from './bots-items-write-support'
import type * as DispatchFacts from '../../../bots/bot-item-dispatch-facts'

const HELPER = { kind: 'bot', botId: 'helper', chatId: 'helper-chat' } as const
const OWNER = { kind: 'bot', botId: 'owner', chatId: 'owner-chat' } as const

vi.mock('./bots-items-write-support', async (actual) => ({
  ...(await actual<typeof WriteSupport>()),
  writerOf: () => ({
    bot: { id: HELPER.botId, name: 'Helper' },
    actor: HELPER,
    source: { kind: 'home', title: null }
  }),
  writeResult: async (_runtime: unknown, outcome: unknown) => outcome
}))
vi.mock('../../../bots/bot-item-dispatch-facts', async (actual) => ({
  ...(await actual<typeof DispatchFacts>()),
  dispatchStarterBotId: (_db: unknown, id: string) =>
    id === 'ctx_helper' ? HELPER.botId : OWNER.botId
}))

describe('bots.items.link from another agent', () => {
  function setup(owner: string = OWNER.botId) {
    const store = BotItemsStore.open(':memory:')
    const { uid } = store.add(
      {
        ownerBotId: owner,
        chatId: OWNER.chatId,
        source: { kind: 'home', title: null },
        title: 'Ship it',
        status: 'working',
        links: [{ kind: 'dispatch', ref: 'ctx_owner' }]
      },
      OWNER
    )
    const remote = {
      add: async (...args: Parameters<BotItemsStore['add']>) => store.add(...args),
      byNumber: async (n: number) => store.byNumber(n),
      get: async (id: string) => store.get(id),
      links: async (id: string) => store.links(id),
      link: async (...args: Parameters<BotItemsStore['link']>) => store.link(...args)
    }
    const link = BOT_ITEMS_WRITE_METHODS.find((method) => method.name === 'bots.items.link')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime fields.
    const context = {
      runtime: {
        botItems: { store: () => remote },
        getOrchestrationDb: () => ({ getDispatchContextById: () => undefined }),
        bots: { list: () => [{ id: 'helper', name: 'Helper' }] }
      }
    } as unknown as Parameters<typeof link.handler>[1]
    const call = (refs: string[], check?: boolean) =>
      link.handler({ item: '1', refs, ...(check ? { check } : {}) }, context)
    return { store, uid, call, context }
  }

  it.each(['me', 'Helper'])(
    'accepts a private session on a self-addressed add (%s)',
    async (forBot) => {
      const { store, context } = setup('helper')
      try {
        await addItem(
          {
            title: 'private',
            forBot,
            links: ['orca_session_id:550e8400-e29b-41d4-a716-446655440000']
          },
          context
        )
        expect(store.links(store.byNumber(2)!.uid)).toMatchObject([
          { kind: 'url', ref: 'urn:orca:session:550e8400-e29b-41d4-a716-446655440000' }
        ])
      } finally {
        store.dispose()
      }
    }
  )
  it('fails a call naming someone else’s worker whole, even one the item already links', async () => {
    const { store, uid, call } = setup()
    await expect(call(['dispatch:ctx_owner', 'https://example.com/run'])).rejects.toThrow(
      /link only workers you started/
    )
    await expect(call(['dispatch:ctx_helper', 'https://example.com/run'])).resolves.toMatchObject({
      uid
    })
    expect(store.links(uid).map((entry) => entry.ref)).toEqual([
      'ctx_owner',
      'ctx_helper',
      'https://example.com/run'
    ])
    store.dispose()
  })

  it('only checks with check set: refused as the write would be, and nothing written', async () => {
    const { store, uid, call } = setup()
    await expect(call(['dispatch:ctx_owner'], true)).rejects.toThrow(
      /link only workers you started/
    )
    await expect(call(['automation:new'], true)).resolves.toBeNull()
    expect(store.links(uid).map((entry) => entry.ref)).toEqual(['ctx_owner'])
    store.dispose()
  })

  it('refuses with check set on a full item, as the write would, unless the link is already there', async () => {
    const { store, uid, call } = setup()
    const urls = Array.from(
      { length: 999 },
      (_, i) => ({ kind: 'url', ref: `https://e.test/${i}` }) as const
    )
    store.link(uid, urls, OWNER)
    await expect(call(['automation:new'], true)).rejects.toThrow('An item takes up to 1000 links.')
    await expect(call(['https://e.test/0'], true)).resolves.toBeNull()
    store.dispose()
  })

  it('refuses terminal handles and cross-bot session links atomically', async () => {
    const { store, uid, call } = setup()
    const sessionRef = 'orca_session_id:550e8400-e29b-41d4-a716-446655440000'

    await expect(call(['term_9f3c'])).rejects.toThrow(
      /orca orchestration worker-start --terminal term_9f3c --item 1 --spec/
    )
    await expect(call(['terminal:term_9f3c'])).rejects.toThrow(
      /orca orchestration worker-start --terminal term_9f3c --item 1 --spec/
    )
    await expect(call([sessionRef])).rejects.toThrow(/own private items/)
    await expect(call(['https://example.com/run', 'term_9f3c'])).rejects.toThrow(
      /orca orchestration worker-start --terminal term_9f3c --item 1 --spec/
    )

    expect(store.links(uid).map((entry) => entry.ref)).toEqual(['ctx_owner'])
    store.dispose()
  })

  it('stores an inert session URN, never interprets a malformed session as a path', async () => {
    const { store, uid, call } = setup('helper')
    const address = 'orca_session_id:550e8400-e29b-41d4-a716-446655440000'
    for (const ref of [
      'orca_session_id:',
      'orca_session_id:term_123456',
      `${address}/other`,
      `${address}?host=another`
    ]) {
      await expect(call([address, ref])).rejects.toThrow(/Expected orca_session_id/)
    }
    expect(store.links(uid)).toHaveLength(1)
    await call([address])
    const ref = store.links(uid).find((link) => link.kind === 'url')?.ref
    expect(ref).toBe('urn:orca:session:550e8400-e29b-41d4-a716-446655440000')
    expect(routeNativeChatHref(ref)).toEqual({ kind: 'none' })
    store.dispose()
  })

  it('keeps linking real file paths, including explicit file: refs whose name starts with term_', async () => {
    const { store, uid, call } = setup()
    await expect(
      call(['/tmp/report.md', 'term_notes.md', 'file:term_notes'])
    ).resolves.toMatchObject({ uid })
    expect(store.links(uid).map(({ kind, ref }) => ({ kind, ref }))).toEqual([
      { kind: 'dispatch', ref: 'ctx_owner' },
      { kind: 'file', ref: '/tmp/report.md' },
      { kind: 'file', ref: 'term_notes' },
      { kind: 'file', ref: 'term_notes.md' }
    ])
    store.dispose()
  })
})
