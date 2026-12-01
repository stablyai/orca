import { afterEach, describe, expect, it } from 'vitest'
import type { BotItemBotActor } from './bot-items-input'
import { BotItemsStore } from './bot-items-store'

const OWNER: BotItemBotActor = { kind: 'bot', botId: 'owner', chatId: 'owner-chat' }
const HELPER: BotItemBotActor = { kind: 'bot', botId: 'helper', chatId: 'helper-chat' }
const NOW = 1_700_000_000_000

describe('bot item unlink', () => {
  const stores: BotItemsStore[] = []
  afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

  function setup() {
    const store = BotItemsStore.open(':memory:')
    stores.push(store)
    const { uid } = store.add(
      {
        ownerBotId: OWNER.botId,
        chatId: OWNER.chatId,
        source: { kind: 'home', title: null },
        title: 'Ship it',
        status: 'working',
        links: []
      },
      OWNER,
      NOW
    )
    return { store, uid }
  }

  it('removes the caller’s own cross-bot link and records the change', () => {
    const { store, uid } = setup()
    store.link(
      uid,
      [{ kind: 'dispatch', ref: 'ctx_helper' }],
      HELPER,
      { ctx_helper: HELPER.botId },
      NOW,
      [],
      { allowOtherBotItem: true }
    )

    const outcome = store.unlink(uid, [{ kind: 'dispatch', ref: 'ctx_helper' }], HELPER, NOW + 1)

    expect(outcome).toMatchObject({ uid })
    expect(store.links(uid)).toEqual([])
    expect(store.events(uid, 0, 10).at(-1)).toMatchObject({
      kind: 'unlinked',
      actor: HELPER,
      data: { links: ['dispatch:ctx_helper'] }
    })
    expect(store.linkStartedWorker(uid, 'ctx_helper', HELPER)).toBeNull()
    expect(store.get(uid)?.status).toBe('working')
  })

  it('lets the owner unlink any link, including from a closed item', () => {
    const { store, uid } = setup()
    store.link(uid, [{ kind: 'url', ref: 'https://example.com/run' }], OWNER, {}, NOW)
    store.close(uid, 'done', undefined, OWNER, undefined, NOW + 1)

    expect(
      store.unlink(uid, [{ kind: 'url', ref: 'https://example.com/run' }], OWNER, NOW + 2)
    ).toMatchObject({ uid })
    expect(store.links(uid)).toEqual([])
    expect(store.get(uid)?.status).toBe('done')
  })

  it('refuses another bot removing a link it did not add', () => {
    const { store, uid } = setup()
    store.link(uid, [{ kind: 'url', ref: 'https://example.com/run' }], OWNER, {}, NOW)

    expect(() =>
      store.unlink(uid, [{ kind: 'url', ref: 'https://example.com/run' }], HELPER, NOW + 1)
    ).toThrow(/you can only remove links your bot added/)
    expect(store.links(uid).map((link) => link.ref)).toEqual(['https://example.com/run'])
  })
})
