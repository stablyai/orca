import { describe, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import type { BotItemLinkView } from '../../../../shared/bots/bot-items'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { BOT_ITEMS_WRITE_METHODS } from './bots-items-write-methods'
import type * as WriteSupport from './bots-items-write-support'

const BOT = { kind: 'bot', botId: 'bot', chatId: 'home' } as const
const shown = vi.hoisted((): { links: BotItemLinkView[] } => ({ links: [] }))

vi.mock('./bots-items-write-support', async (actual) => ({
  ...(await actual<typeof WriteSupport>()),
  writerOf: () => ({ bot: { id: BOT.botId }, actor: BOT, sessionId: 'home', source: {} }),
  // The item as shown, with the write's own outcome: null when it changed nothing.
  writeResult: async (_context: unknown, outcome: { eventId: number | null }) => ({
    item: makeTestBotItem(1, { status: 'waiting', links: shown.links }),
    eventId: outcome.eventId === null ? null : `e${outcome.eventId}`
  })
}))

describe('bots.items.set --status waiting', () => {
  async function setWaiting(
    links: BotItemLinkView[],
    {
      watched = false,
      before = 'working',
      note = 'CI',
      watchReadFails = false
    }: {
      watched?: boolean
      /** Waiting already (on the note `CI`), or In progress. */
      before?: 'working' | 'waiting'
      note?: string
      watchReadFails?: boolean
    } = {}
  ) {
    shown.links = links
    const store = BotItemsStore.open(':memory:')
    const { uid } = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'Ship it',
        status: 'working',
        links: watched ? [{ kind: 'pr', ref: 'o/r#12' }] : []
      },
      BOT
    )
    if (before === 'waiting') {
      store.set(uid, { status: 'waiting', note: 'CI' }, BOT)
    }
    if (watched) {
      store.prWatchArm({
        botId: BOT.botId,
        prSubject: 'o/r#12',
        itemUid: uid,
        chatId: BOT.chatId,
        lastEventId: 1,
        now: 1
      })
      expect(store.prWatchedItemUids([uid, 'other'])).toEqual([uid])
    }
    let sets = 0
    const eventsBefore = store.events(uid, 0, 50).length
    const set = BOT_ITEMS_WRITE_METHODS.find((method) => method.name === 'bots.items.set')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime fields.
    const context = {
      runtime: {
        botItems: {
          store: () => ({
            byNumber: async (n: number) => store.byNumber(n),
            get: async (id: string) => store.get(id),
            set: async (...args: Parameters<BotItemsStore['set']>) => {
              sets += 1
              return store.set(...args)
            },
            // The store's own worker read, after the write committed.
            prWatchedItemUids: async (uids: readonly string[]) => {
              if (watchReadFails) {
                throw new Error('bots DB worker busy')
              }
              return store.prWatchedItemUids(uids)
            }
          })
        }
      }
    } as unknown as Parameters<typeof set.handler>[1]
    const result = await set.handler({ item: '1', status: 'waiting', note }, context)
    const written = {
      status: store.get(uid)?.status,
      events: store.events(uid, 0, 50).map(({ kind }) => kind),
      added: store.events(uid, 0, 50).length - eventsBefore,
      sets
    }
    store.dispose()
    return { warning: warningOf(result), written }
  }

  function warningOf(result: unknown): string | undefined {
    return typeof result === 'object' &&
      result !== null &&
      'warning' in result &&
      typeof result.warning === 'string'
      ? result.warning
      : undefined
  }

  it('still sets Waiting, and warns once when nothing linked will wake the bot', async () => {
    const result = await setWaiting([])
    expect(result.warning).toMatch(/^Warning: no wait or worker is linked to this item\./)
    expect(result.warning).toContain('bot item link 1 automation:<id>')
    expect(result.warning).not.toContain('\n')
  })

  it('says nothing when a PR watch on the item will wake the bot', async () => {
    expect((await setWaiting([], { watched: true })).warning).toBeUndefined()
  })

  it('warns again on a new wait for an item already Waiting', async () => {
    expect((await setWaiting([], { before: 'waiting', note: 'Review' })).warning).toBeDefined()
  })

  it('keeps the committed Waiting write, once, and drops only the warning when the PR-watch read fails', async () => {
    const read = await setWaiting([])
    const failed = await setWaiting([], { watchReadFails: true })
    expect(failed.warning).toBeUndefined()
    expect(failed.written).toEqual(read.written)
    expect(failed.written.status).toBe('waiting')
    expect(failed.written.sets).toBe(1)
  })

  it('says nothing when the write changed nothing', async () => {
    const same = await setWaiting([], { before: 'waiting', note: 'CI' })
    expect(same.written.added).toBe(0)
    expect(same.warning).toBeUndefined()
  })

  it('says nothing when an active wait or a live worker is linked', async () => {
    const wait: BotItemLinkView = { kind: 'automation', ref: 'a1', name: 'CI', active: true }
    const worker: BotItemLinkView = {
      kind: 'dispatch',
      ref: 'ctx_1',
      latest: null,
      title: 'Fix it',
      state: 'working',
      host: null,
      startedAt: 0,
      settledAt: null,
      report: null,
      pr: null
    }
    expect((await setWaiting([wait])).warning).toBeUndefined()
    expect((await setWaiting([worker])).warning).toBeUndefined()
    expect(
      (
        await setWaiting([
          { ...wait, active: false },
          { ...worker, state: 'completed' }
        ])
      ).warning
    ).toBeDefined()
  })
})
