import { afterEach, describe, expect, it, vi } from 'vitest'
import { BOT_ITEM_LIMITS } from '../../../shared/bots/items/bot-items'
import type { RpcContext } from '../../runtime/rpc/core'
import { BOT_ITEMS_OWNER_METHODS } from '../../runtime/rpc/methods/bots/items/owner-methods'
import { asRuntime } from '../chats/bot-finished-chat-close.test-fixture'
import { BotItemError } from './bot-item-error'
import { BotItemsStore } from './bot-items-store'

const ACTOR = { kind: 'bot', botId: 'bot-1', chatId: 'chat-1' } as const
const OWNER = { kind: 'owner' } as const

const stores: BotItemsStore[] = []
afterEach(() => {
  stores.splice(0).forEach((store) => store.dispose())
  vi.restoreAllMocks()
})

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

type BotItemsOfContext = RpcContext['runtime']['parts']['bots']['botItems']

function editContext(
  store: BotItemsStore,
  changed: BotItemsOfContext['changed'],
  sendOwedMail: BotItemsOfContext['sendOwedMail']
): RpcContext {
  return {
    runtime: asRuntime({
      parts: {
        bots: {
          records: { assertEnabled: () => {}, list: () => [] },
          botItems: { store: () => store, changed, sendOwedMail }
        }
      }
    })
  }
}

describe('owner item edits', () => {
  it('persists the title with an edited event and refuses a stale expectedVersion', () => {
    const { store, uid, version } = seeded()
    const result = store.ownerEdit(
      uid,
      { title: 'Renamed title', expectedOwnerBotId: 'bot-1', expectedVersion: version },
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
      errorCode(() =>
        store.ownerEdit(
          uid,
          { title: 'Stale', expectedOwnerBotId: 'bot-1', expectedVersion: version },
          OWNER
        )
      )
    ).toBe('item_changed')
    expect(store.get(uid)).toMatchObject({ title: 'Renamed title', version: version + 1 })
  })

  it('treats the same title as a no-op and lets the owner rename a closed item', () => {
    const { store, uid, version } = seeded()
    const same = store.ownerEdit(
      uid,
      { title: 'Original title', expectedOwnerBotId: 'bot-1', expectedVersion: version },
      OWNER
    )
    expect(same).toMatchObject({ uid, eventId: null, unchanged: true })
    expect(store.get(uid)?.version).toBe(version)

    store.set(uid, { status: 'done', note: 'Finished' }, ACTOR, 1_500)
    const closedVersion = store.get(uid)!.version
    expect(
      errorCode(() =>
        store.ownerEdit(
          uid,
          { title: '', expectedOwnerBotId: 'bot-1', expectedVersion: closedVersion },
          OWNER
        )
      )
    ).toBe('invalid_argument')
    expect(
      errorCode(() =>
        store.ownerEdit(
          uid,
          {
            title: 'x'.repeat(BOT_ITEM_LIMITS.title + 1),
            expectedOwnerBotId: 'bot-1',
            expectedVersion: closedVersion
          },
          OWNER
        )
      )
    ).toBe('invalid_argument')
    store.ownerEdit(
      uid,
      { title: 'Closed but renamed', expectedOwnerBotId: 'bot-1', expectedVersion: closedVersion },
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
    const context = editContext(store, changed, sendOwedMail)

    await expect(
      edit.handler(
        { botId: 'bot-1', item: uid, title: 'Agent rename' },
        { ...context, caller: { kind: 'local-cli' } }
      )
    ).rejects.toThrow('Only your owner changes items this way')
    await expect(
      edit.handler({ botId: 'bot-other', item: uid, title: 'Wrong bot' }, context)
    ).rejects.toThrow('No item 1')
    expect(store.get(uid)?.title).toBe('Original title')
    expect(changed).not.toHaveBeenCalled()

    await expect(
      edit.params
        .parseAsync({ botId: 'bot-1', item: uid, title: 'Owner rename' })
        .then((params) => edit.handler(params, context))
    ).resolves.toMatchObject({ uid, unchanged: false })
    expect(store.get(uid)?.title).toBe('Owner rename')
    expect(changed).toHaveBeenCalledWith([expect.objectContaining({ uid })])
    expect(sendOwedMail).toHaveBeenCalledOnce()
  })

  it('refuses an edit naming an owner bot that no longer owns the item, even without a version', () => {
    const { store, uid } = seeded()
    store.reassign(
      uid,
      {
        kind: 'bot',
        botId: 'bot-2',
        name: 'Other Bot',
        chatId: 'chat-2',
        source: { kind: 'home', title: null }
      },
      OWNER,
      {},
      1_500
    )
    const moved = store.get(uid)!
    expect(
      errorCode(() =>
        store.ownerEdit(uid, { title: 'Moved rename', expectedOwnerBotId: 'bot-1' }, OWNER)
      )
    ).toBe('not_found')
    expect(store.get(uid)).toMatchObject({
      ownerBotId: 'bot-2',
      title: 'Original title',
      version: moved.version
    })
  })

  it('refuses a rename whose item moves after the handler scoped it', async () => {
    const { store, uid } = seeded()
    const changed = vi.fn()
    const sendOwedMail = vi.fn(async () => {})
    const edit = BOT_ITEMS_OWNER_METHODS.find((method) => method.name === 'bots.items.owner.edit')!
    const context = editContext(store, changed, sendOwedMail)
    const pending = edit.handler({ botId: 'bot-1', item: uid, title: 'Raced rename' }, context)
    // Runs before the handler's awaited item read resumes and reaches the store write.
    store.reassign(
      uid,
      {
        kind: 'bot',
        botId: 'bot-2',
        name: 'Other Bot',
        chatId: 'chat-2',
        source: { kind: 'home', title: null }
      },
      OWNER,
      {},
      1_500
    )
    await expect(pending).rejects.toThrow('No item 1')
    expect(store.get(uid)).toMatchObject({ ownerBotId: 'bot-2', title: 'Original title' })
    expect(changed).not.toHaveBeenCalled()
    expect(sendOwedMail).not.toHaveBeenCalled()
  })

  it('returns the committed rename when the owed mail drain rejects', async () => {
    const { store, uid } = seeded()
    const changed = vi.fn()
    const sendOwedMail = vi.fn(async () => {
      throw new Error('mail failed')
    })
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const edit = BOT_ITEMS_OWNER_METHODS.find((method) => method.name === 'bots.items.owner.edit')!
    const context = editContext(store, changed, sendOwedMail)
    await expect(
      edit.handler({ botId: 'bot-1', item: uid, title: 'Renamed despite mail' }, context)
    ).resolves.toMatchObject({ uid, unchanged: false })
    expect(store.get(uid)?.title).toBe('Renamed despite mail')
    expect(changed).toHaveBeenCalledWith([expect.objectContaining({ uid })])
    await vi.waitFor(() => expect(warn).toHaveBeenCalled())
  })
})
