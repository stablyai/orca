import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_ITEM_LIMITS } from '../../shared/bots/bot-items'
import type { RpcContext } from '../runtime/rpc/core'
import { BOT_ITEMS_OWNER_METHODS } from '../runtime/rpc/methods/bots-items-owner-methods'
import { BotItemError } from './bot-item-error'
import { BotItemsStore } from './bot-items-store'

const ACTOR = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const
const OWNER = { kind: 'owner' } as const

const stores: BotItemsStore[] = []
afterEach(() => stores.splice(0).forEach((store) => store.dispose()))

function seeded(): { store: BotItemsStore; uid: string; version: number } {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  const { uid } = store.add(
    {
      ownerBotId: 'bot-1',
      chatId: 'chat-1',
      source: { kind: 'home', title: null },
      title: 'Original title',
      status: 'working',
      links: []
    },
    ACTOR,
    1_000
  )
  return { store, uid, version: store.get(uid)!.version }
}

function errorCode(run: () => unknown): string {
  try {
    run()
  } catch (error) {
    return error instanceof BotItemError ? error.code : 'not a BotItemError'
  }
  return 'no error'
}

describe('owner item edits', () => {
  it('persists the title with an edited event and refuses a stale expectedVersion', () => {
    const { store, uid, version } = seeded()
    const result = store.ownerEdit(
      uid,
      { title: 'Renamed title', expectedVersion: version },
      OWNER,
      2_000
    )
    expect(result.eventId).not.toBeNull()
    expect(store.get(uid)).toMatchObject({ title: 'Renamed title', version: version + 1 })
    const events = store.events(uid, 0, 10)
    expect(events.at(-1)).toMatchObject({
      kind: 'edited',
      actor: { kind: 'owner' },
      data: { fields: { title: { from: 'Original title', to: 'Renamed title' } } }
    })
    expect(store.owedMail(0).mails).toHaveLength(1)
    expect(store.owedMail(0).mails[0]?.changes[0]?.event.id).toBe(result.eventId)

    expect(
      errorCode(() => store.ownerEdit(uid, { title: 'Stale', expectedVersion: version }, OWNER))
    ).toBe('item_changed')
    expect(store.get(uid)).toMatchObject({ title: 'Renamed title', version: version + 1 })
  })

  it('treats the same title as a no-op and lets the owner rename a closed item', () => {
    const { store, uid, version } = seeded()
    const same = store.ownerEdit(uid, { title: 'Original title', expectedVersion: version }, OWNER)
    expect(same).toMatchObject({ uid, eventId: null, unchanged: true })
    expect(store.get(uid)?.version).toBe(version)

    store.set(uid, { status: 'done', note: 'Finished' }, ACTOR, 1_500)
    const closedVersion = store.get(uid)!.version
    expect(
      errorCode(() => store.ownerEdit(uid, { title: '', expectedVersion: closedVersion }, OWNER))
    ).toBe('invalid_argument')
    expect(
      errorCode(() =>
        store.ownerEdit(
          uid,
          { title: 'x'.repeat(BOT_ITEM_LIMITS.title + 1), expectedVersion: closedVersion },
          OWNER
        )
      )
    ).toBe('invalid_argument')
    store.ownerEdit(
      uid,
      { title: 'Closed but renamed', expectedVersion: closedVersion },
      OWNER,
      2_000
    )
    expect(store.get(uid)).toMatchObject({
      title: 'Closed but renamed',
      status: 'done',
      version: closedVersion + 1
    })
  })

  it('refuses non-owner callers and items of another bot through the owner RPC', async () => {
    const { store, uid } = seeded()
    const changed = vi.fn()
    const sendOwedMail = vi.fn(async () => {})
    const edit = BOT_ITEMS_OWNER_METHODS.find((method) => method.name === 'bots.items.owner.edit')!
    const context = (caller?: RpcContext['caller']): RpcContext =>
      ({
        caller,
        runtime: {
          bots: { assertEnabled: () => {}, list: () => [] },
          botItems: { store: () => store, changed, sendOwedMail }
        }
      }) as unknown as RpcContext

    await expect(
      edit.handler(
        { botId: 'bot-1', item: uid, title: 'Agent rename' },
        context({ kind: 'local-cli' })
      )
    ).rejects.toThrow('Only your owner changes items this way')
    await expect(
      edit.handler({ botId: 'bot-other', item: uid, title: 'Wrong bot' }, context())
    ).rejects.toThrow('No item 1')
    expect(store.get(uid)?.title).toBe('Original title')
    expect(changed).not.toHaveBeenCalled()

    await expect(
      edit.params
        .parseAsync({ botId: 'bot-1', item: uid, title: 'Owner rename' })
        .then((params) => edit.handler(params, context()))
    ).resolves.toMatchObject({ uid, unchanged: false })
    expect(store.get(uid)?.title).toBe('Owner rename')
    expect(changed).toHaveBeenCalledWith([expect.objectContaining({ uid })])
    expect(sendOwedMail).toHaveBeenCalledOnce()
  })
})
