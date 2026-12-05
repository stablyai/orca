import { describe, expect, it, vi } from 'vitest'
import { makeTestBotItem } from '../../../../shared/bots/bot-item.test-fixture'
import type { BotItemLinkView } from '../../../../shared/bots/bot-items'
import { BotItemsStore } from '../../../bots/bot-items-store'
import { PR_WATCH_INACTIVITY_CUTOFF_MS } from '../../../bots/bot-pr-watch-triggers'
import { BOT_ITEMS_WRITE_METHODS } from './bots-items-write-methods'
import type * as WriteSupport from './bots-items-write-support'

const BOT = { kind: 'bot', botId: 'bot', chatId: 'home' } as const
const shown = vi.hoisted(() => ({ links: [] as BotItemLinkView[], eventId: 'e2' as string | null }))

vi.mock('./bots-items-write-support', async (actual) => ({
  ...(await actual<typeof WriteSupport>()),
  writerOf: () => ({ bot: { id: BOT.botId }, actor: BOT, sessionId: 'home', source: {} }),
  writeResult: async () => ({
    item: makeTestBotItem(1, { status: 'waiting', links: shown.links }),
    eventId: shown.eventId
  })
}))

describe('bots.items.set --status waiting', () => {
  async function setWaiting(
    links: BotItemLinkView[],
    eventId: string | null = 'e2',
    watched: false | 'active' | 'inactive' = false,
    before: 'working' | 'waiting' = 'working'
  ) {
    shown.links = links
    shown.eventId = eventId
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
        // Past the inactivity cutoff, the watch drops every event: it wakes nothing.
        now: watched === 'active' ? Date.now() : Date.now() - PR_WATCH_INACTIVITY_CUTOFF_MS - 1
      })
      expect(store.prWatchedItemUids([uid, 'other'])).toEqual(watched === 'active' ? [uid] : [])
    }
    const set = BOT_ITEMS_WRITE_METHODS.find((method) => method.name === 'bots.items.set')!
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the handler reads only these runtime fields.
    const context = {
      runtime: {
        botItems: {
          store: () => ({
            byNumber: async (n: number) => store.byNumber(n),
            get: async (id: string) => store.get(id),
            set: async (...args: Parameters<BotItemsStore['set']>) => store.set(...args),
            prWatchedItemUids: async (uids: readonly string[]) => store.prWatchedItemUids(uids)
          })
        }
      }
    } as unknown as Parameters<typeof set.handler>[1]
    const result = await set.handler({ item: '1', status: 'waiting', note: 'CI' }, context)
    store.dispose()
    return result as { warning?: string }
  }

  it('still sets Waiting, and warns once when nothing linked will wake the bot', async () => {
    const result = await setWaiting([])
    expect(result.warning).toMatch(/^Warning: no wait or worker is linked to this item\./)
    expect(result.warning).toContain('bot item link 1 automation:<id>')
    expect(result.warning).not.toContain('\n')
  })

  it('says nothing when a PR watch on the item will wake the bot', async () => {
    expect((await setWaiting([], 'e2', 'active')).warning).toBeUndefined()
    expect((await setWaiting([], 'e2', 'inactive')).warning).toBeDefined()
  })

  it('warns again on a new wait for an item already Waiting', async () => {
    expect((await setWaiting([], 'e2', false, 'waiting')).warning).toBeDefined()
  })

  it('says nothing when the write changed nothing', async () => {
    expect((await setWaiting([], null)).warning).toBeUndefined()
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
