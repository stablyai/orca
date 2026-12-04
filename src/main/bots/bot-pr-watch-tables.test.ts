import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { migrateSqliteSchema } from '../sqlite/sqlite-schema-write-floor'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { BOT_ITEMS_MIGRATIONS } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-a', chatId: 'chat-a' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }
const NOW = 1_700_000_000_000

describe('BotPrWatchTables in bot-items.sqlite', () => {
  const dirs: string[] = []
  afterEach(() => dirs.splice(0).forEach((d) => rmSync(d, { recursive: true, force: true })))

  function openTempStore(): { path: string; store: BotItemsStore } {
    const dir = mkdtempSync(join(tmpdir(), 'orca-pr-watch-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    return { path, store: BotItemsStore.open(path) }
  }

  it('keeps write_floor at 4 so older builds can still open and write bot-items.sqlite on rollback', () => {
    const { path, store } = openTempStore()
    const item = store.add(
      {
        ownerBotId: BOT.botId,
        chatId: BOT.chatId,
        source: { kind: 'home', title: null },
        title: 'PR work',
        status: 'working',
        links: [{ kind: 'pr', ref: 'acme/app#10' }]
      },
      BOT
    )
    store.prWatchArm({
      botId: BOT.botId,
      prSubject: 'acme/app#10',
      itemUid: item.uid,
      chatId: BOT.chatId,
      lastEventId: 1,
      now: NOW
    })
    store.dispose()

    // Simulate last stable release (only knows the first 4 migrations).
    const raw = new SyncDatabase(path)
    try {
      expect(migrateSqliteSchema(raw, BOT_ITEMS_MIGRATIONS.slice(0, 4))).toBe('newer')
      expect(raw.pragma('user_version', { simple: true })).toBe(5)
      expect(
        raw.prepare("SELECT value FROM schema_meta WHERE key = 'write_floor'").get()?.value
      ).toBe(4)
    } finally {
      raw.close()
    }
  })

  it('keeps terminal tombstones crash-safe so stale open caches never resurrect merged/closed PRs', () => {
    const { store } = openTempStore()
    try {
      const item = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: 'Merged PR',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#77' }]
        },
        BOT
      )
      store.prWatchArm({
        botId: BOT.botId,
        prSubject: 'acme/app#77',
        itemUid: item.uid,
        chatId: BOT.chatId,
        lastEventId: 1,
        now: NOW
      })
      expect(store.prWatchMarkTerminal('acme/app#77', 'merged', 'ev-merge-1', NOW + 100)).toBe(true)

      // Stale open item sync + arm retry after crash must NOT re-arm the terminal PR.
      const sync = store.prWatchSync({ botId: null }, NOW + 200)
      expect(sync.candidates).toEqual([])
      expect(sync.activeWatches).toEqual([])
      const rearm = store.prWatchArm({
        botId: BOT.botId,
        prSubject: 'acme/app#77',
        itemUid: item.uid,
        chatId: BOT.chatId,
        lastEventId: 1,
        now: NOW + 300
      })
      expect(rearm.subscriptionChanged).toBe(false)
      expect(rearm.watch?.pausedReason).toBe('merged')
    } finally {
      store.dispose()
    }
  })

  it('advances scan watermark on bot bursts and discovers owner replies buried behind 25+ bot events', () => {
    const { store } = openTempStore()
    try {
      const item = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: 'Paused PR',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#88' }]
        },
        BOT
      )
      const created = store.get(item.uid)!
      store.prWatchArm({
        botId: BOT.botId,
        prSubject: 'acme/app#88',
        itemUid: item.uid,
        chatId: BOT.chatId,
        lastEventId: created.lastEventId,
        now: NOW
      })
      store.prWatchUpdate(BOT.botId, 'acme/app#88', {
        pausedReason: 'ci_conflict_cap',
        ciCycles: 3,
        commentWakes: 5,
        updatedAt: NOW + 10
      })

      // Bot-only writes advance scannedEventId without resuming the safety pause.
      for (let i = 0; i < 5; i++) {
        store.comment(item.uid, `bot update ${i}`, BOT)
      }
      const botOnly = store.prWatchSync({ itemUid: item.uid }, NOW + 100)
      expect(botOnly.subscriptionChanged).toBe(false)
      const afterBot = store.prWatchByPr('acme/app#88')[0]!
      expect(afterBot.pausedReason).toBe('ci_conflict_cap')
      expect(afterBot.scannedEventId).toBe(store.get(item.uid)!.lastEventId)

      // Owner replies, followed by 25 bot events (past any 20-event window!).
      store.ownerComment(item.uid, 'go ahead and keep fixing', OWNER)
      for (let i = 0; i < 25; i++) {
        store.comment(item.uid, `bot follow-up ${i}`, BOT)
      }
      const resumed = store.prWatchSync({ itemUid: item.uid }, NOW + 500)
      expect(resumed.subscriptionChanged).toBe(true)
      const w = store.prWatchByPr('acme/app#88')[0]!
      expect(w.pausedReason).toBeNull()
      expect(w.ciCycles).toBe(0)
      expect(w.commentWakes).toBe(0)
      expect(w.scannedEventId).toBe(store.get(item.uid)!.lastEventId)
    } finally {
      store.dispose()
    }
  })

  it('hands off active watch to sibling open item on close, and pauses/reactivates when last item closes/reopens', () => {
    const { store } = openTempStore()
    try {
      const i1 = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: 'chat-1',
          source: { kind: 'home', title: null },
          title: 'Item 1',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#99' }]
        },
        BOT
      )
      const i2 = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: 'chat-2',
          source: { kind: 'home', title: null },
          title: 'Item 2',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#99' }]
        },
        BOT
      )
      store.prWatchArm({
        botId: BOT.botId,
        prSubject: 'acme/app#99',
        itemUid: i1.uid,
        chatId: 'chat-1',
        lastEventId: store.get(i1.uid)!.lastEventId,
        now: NOW
      })

      // Close item 1 -> hands off cleanly to open sibling item 2 without dropping active watch.
      store.close(i1.uid, 'done', 'finished 1', BOT)
      const handoff = store.prWatchSync({ itemUid: i1.uid }, NOW + 20)
      expect(handoff.subscriptionChanged).toBe(false)
      expect(store.prWatchByPr('acme/app#99')[0]).toMatchObject({
        itemUid: i2.uid,
        chatId: 'chat-2',
        pausedReason: null
      })

      // Close item 2 -> no open item left -> pauses with item_closed.
      store.close(i2.uid, 'done', 'finished 2', BOT)
      const closed = store.prWatchSync({ itemUid: i2.uid }, NOW + 40)
      expect(closed.subscriptionChanged).toBe(true)
      expect(store.prWatchByPr('acme/app#99')[0]?.pausedReason).toBe('item_closed')

      // Re-arming on a new open item reactivates from item_closed.
      const i3 = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: 'chat-3',
          source: { kind: 'home', title: null },
          title: 'Item 3',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#99' }]
        },
        BOT
      )
      const reactivated = store.prWatchArm({
        botId: BOT.botId,
        prSubject: 'acme/app#99',
        itemUid: i3.uid,
        chatId: 'chat-3',
        lastEventId: store.get(i3.uid)!.lastEventId,
        now: NOW + 50
      })
      expect(reactivated.subscriptionChanged).toBe(true)
      expect(reactivated.watch).toMatchObject({ itemUid: i3.uid, pausedReason: null })
    } finally {
      store.dispose()
    }
  })
})
