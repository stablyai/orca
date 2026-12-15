import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import SyncDatabase from '../sqlite/sync-database'
import { migrateSqliteSchema } from '../sqlite/sqlite-schema-write-floor'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { BOT_ITEMS_MIGRATIONS } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'
import { PR_WATCH_INACTIVITY_CUTOFF_MS } from './bot-pr-watch-triggers'

const BOT: BotItemBotActor = { kind: 'bot', botId: 'bot-a', chatId: 'chat-a' }
const BOT_B: BotItemBotActor = { kind: 'bot', botId: 'bot-b', chatId: 'chat-b' }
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

  it('keeps write_floor at 4 for rollback and uses indexes (no table scans) for PR lookup and open sync', () => {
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

    const raw = new SyncDatabase(path)
    try {
      expect(raw.pragma('user_version', { simple: true })).toBe(BOT_ITEMS_MIGRATIONS.length)
      expect(
        raw.prepare("SELECT value FROM schema_meta WHERE key = 'write_floor'").get()?.value
      ).toBe(BOT_ITEMS_MIGRATIONS.length)
      // Step 6 (bot_pr_watches) itself did not raise the floor above step 5.
      const v6 = new SyncDatabase(':memory:')
      try {
        expect(migrateSqliteSchema(v6, BOT_ITEMS_MIGRATIONS.slice(0, 6))).toBe('current')
        expect(migrateSqliteSchema(v6, BOT_ITEMS_MIGRATIONS.slice(0, 5))).toBe('newer')
      } finally {
        v6.close()
      }

      const prPlan = JSON.stringify(
        raw
          .prepare('EXPLAIN QUERY PLAN SELECT data FROM bot_pr_watches WHERE pr_subject = ?')
          .all('acme/app#10')
      )
      expect(prPlan).toContain('idx_bot_pr_watches_pr')
      const syncPlan = JSON.stringify(
        raw
          .prepare(
            "EXPLAIN QUERY PLAN SELECT data FROM bot_pr_watches WHERE (paused_reason IS NULL OR paused_reason NOT IN ('merged', 'closed')) AND bot_id = ?"
          )
          .all('bot-a')
      )
      expect(syncPlan).toContain('idx_bot_pr_watches_open')
    } finally {
      raw.close()
    }
  })

  it('prevents cross-bot terminal resurrection, scopes bot activeWatches, deduplicates candidates, and skips no-op updates', () => {
    const { store } = openTempStore()
    try {
      const iA = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: BOT.chatId,
          source: { kind: 'home', title: null },
          title: 'Bot A PR',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#77' }]
        },
        BOT
      )
      const iB = store.add(
        {
          ownerBotId: BOT_B.botId,
          chatId: BOT_B.chatId,
          source: { kind: 'home', title: null },
          title: 'Bot B same PR',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#77' }]
        },
        BOT_B
      )
      store.prWatchArm({
        botId: BOT.botId,
        prSubject: 'acme/app#77',
        itemUid: iA.uid,
        chatId: BOT.chatId,
        lastEventId: 1,
        now: NOW
      })
      expect(store.prWatchMarkTerminal('acme/app#77', 'merged', 'ev-merge-1', NOW + 100)).toBe(true)

      // Neither bot A nor bot B can resurrect a merged PR.
      expect(store.prWatchSync({ botId: null }, NOW + 200).candidates).toEqual([])
      expect(
        store.prWatchArm({
          botId: BOT_B.botId,
          prSubject: 'acme/app#77',
          itemUid: iB.uid,
          chatId: BOT_B.chatId,
          lastEventId: 1,
          now: NOW + 300
        }).subscriptionChanged
      ).toBe(false)

      // Duplicate links across two open items deduplicate to one candidate (newest item) and bot-scoped sync only returns that bot's watches.
      const dup1 = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: 'c1',
          source: { kind: 'home', title: null },
          title: 'Dup 1',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#55' }]
        },
        BOT
      )
      const dup2 = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: 'c2',
          source: { kind: 'home', title: null },
          title: 'Dup 2',
          status: 'working',
          links: [{ kind: 'pr', ref: 'Acme/App#55' }]
        },
        BOT
      )
      const syncA = store.prWatchSync({ botId: BOT.botId }, NOW + 400)
      expect(syncA.candidates.filter((c) => c.prSubject === 'acme/app#55')).toHaveLength(1)
      expect(syncA.candidates[0]?.itemUid).toBe(dup2.uid)
      store.prWatchArm({
        botId: BOT.botId,
        prSubject: 'acme/app#55',
        itemUid: dup1.uid,
        chatId: 'c1',
        lastEventId: 1,
        now: NOW + 410
      })
      expect(store.prWatchSync({ botId: BOT_B.botId }, NOW + 420).activeWatches).toEqual([])
      // Mixed patch with undefined values preserves existing fields instead of erasing or throwing.
      const mixed = store.prWatchUpdate(BOT.botId, 'acme/app#55', {
        ciCycles: 1,
        humanAt: undefined,
        pausedReason: undefined
      })
      expect(mixed).toMatchObject({ ciCycles: 1, humanAt: NOW + 410, pausedReason: null })
      // No-op update returns existing row unchanged.
      expect(store.prWatchUpdate(BOT.botId, 'acme/app#55', { ciCycles: 1 })?.updatedAt).toBe(
        NOW + 410
      )
    } finally {
      store.dispose()
    }
  })

  it('handles human reassignment, same-bot chat reassignment, and active sibling counter reset', () => {
    const { store } = openTempStore()
    try {
      const i1 = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: 'chat-a',
          source: { kind: 'home', title: null },
          title: 'Reassign item',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#120' }]
        },
        BOT
      )
      store.prWatchArm({
        botId: BOT.botId,
        prSubject: 'acme/app#120',
        itemUid: i1.uid,
        chatId: 'chat-a',
        lastEventId: store.get(i1.uid)!.lastEventId,
        now: NOW
      })
      // Same-bot chat reassignment refreshes persisted chatId.
      store.reassign(i1.uid, { kind: 'bot', botId: BOT.botId, name: null, chatId: 'chat-b' }, OWNER)
      store.prWatchSync({ itemUid: i1.uid }, NOW + 10)
      expect(store.prWatchByPr('acme/app#120')[0]?.chatId).toBe('chat-b')

      // Human reassignment of a safety-paused watch must NOT resume it; transitions to item_closed and yields no candidate.
      store.prWatchUpdate(BOT.botId, 'acme/app#120', {
        pausedReason: 'human_takeover',
        updatedAt: NOW + 20
      })
      store.reassign(i1.uid, { kind: 'owner' }, OWNER)
      const afterHuman = store.prWatchSync({ itemUid: i1.uid }, NOW + 30)
      expect(afterHuman.candidates).toEqual([])
      expect(store.prWatchByPr('acme/app#120')[0]?.pausedReason).toBe('item_closed')

      // Active watch at ciCycles=3 handed off to open sibling with fresh owner reply resets ciCycles to 0.
      const a1 = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: 'c1',
          source: { kind: 'home', title: null },
          title: 'Active 1',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#121' }]
        },
        BOT
      )
      const a2 = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: 'c2',
          source: { kind: 'home', title: null },
          title: 'Active 2',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#121' }]
        },
        BOT
      )
      store.prWatchArm({
        botId: BOT.botId,
        prSubject: 'acme/app#121',
        itemUid: a1.uid,
        chatId: 'c1',
        lastEventId: store.get(a1.uid)!.lastEventId,
        now: NOW - 5000
      })
      store.prWatchUpdate(BOT.botId, 'acme/app#121', { ciCycles: 3, updatedAt: NOW - 4000 })
      store.ownerComment(a2.uid, 'please retry', OWNER)
      store.close(a1.uid, 'done', 'done', BOT)
      store.prWatchSync({ itemUid: a1.uid }, NOW + 50)
      expect(store.prWatchByPr('acme/app#121')[0]).toMatchObject({
        itemUid: a2.uid,
        chatId: 'c2',
        pausedReason: null,
        ciCycles: 0
      })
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
      store.prWatchArm({
        botId: BOT.botId,
        prSubject: 'acme/app#88',
        itemUid: item.uid,
        chatId: BOT.chatId,
        lastEventId: store.get(item.uid)!.lastEventId,
        now: NOW
      })
      store.prWatchUpdate(BOT.botId, 'acme/app#88', {
        pausedReason: 'ci_conflict_cap',
        ciCycles: 3,
        commentWakes: 5,
        updatedAt: NOW + 10
      })
      for (let i = 0; i < 5; i++) {
        store.comment(item.uid, `bot update ${i}`, BOT)
      }
      expect(store.prWatchSync({ itemUid: item.uid }, NOW + 100).subscriptionChanged).toBe(false)
      expect(store.prWatchByPr('acme/app#88')[0]?.scannedEventId).toBe(
        store.get(item.uid)!.lastEventId
      )

      store.ownerComment(item.uid, 'go ahead and keep fixing', OWNER)
      for (let i = 0; i < 25; i++) {
        store.comment(item.uid, `bot follow-up ${i}`, BOT)
      }
      const resumed = store.prWatchSync({ itemUid: item.uid }, NOW + 500)
      expect(resumed.subscriptionChanged).toBe(true)
      expect(store.prWatchByPr('acme/app#88')[0]).toMatchObject({
        pausedReason: null,
        ciCycles: 0,
        commentWakes: 0,
        scannedEventId: store.get(item.uid)!.lastEventId
      })
    } finally {
      store.dispose()
    }
  })

  it('unwedges safety-paused closed items, preserves sibling owner replies on handoff, and refreshes headSha/draft/counters on reactivation', () => {
    const { store } = openTempStore()
    try {
      const oldTime = NOW - PR_WATCH_INACTIVITY_CUTOFF_MS - 10_000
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
        headSha: 'aaa111',
        draft: true,
        lastEventId: store.get(i1.uid)!.lastEventId,
        now: oldTime
      })
      store.prWatchUpdate(BOT.botId, 'acme/app#99', {
        pausedReason: 'ci_conflict_cap',
        ciCycles: 3,
        commentWakes: 9,
        updatedAt: oldTime + 10
      })

      // Owner replied on sibling item 2, then item 1 closes -> hands off AND preserves sibling's owner activity & resumes!
      store.ownerComment(i2.uid, 'continue on item 2', OWNER)
      store.close(i1.uid, 'done', 'finished 1', BOT)
      const handoff = store.prWatchSync({ itemUid: i1.uid }, NOW)
      expect(handoff.subscriptionChanged).toBe(true)
      const handed = store.prWatchByPr('acme/app#99')[0]!
      expect(handed).toMatchObject({
        itemUid: i2.uid,
        chatId: 'chat-2',
        pausedReason: null,
        ciCycles: 0
      })
      expect(handed.humanAt).toBeGreaterThan(oldTime)

      // Hit safety pause on i2, then close last open item i2 -> transitions to item_closed (never wedged!).
      store.prWatchUpdate(BOT.botId, 'acme/app#99', {
        pausedReason: 'comment_cap',
        commentWakes: 10,
        updatedAt: NOW + 10
      })
      store.close(i2.uid, 'done', 'finished 2', BOT)
      store.prWatchSync({ itemUid: i2.uid }, NOW + 20)
      expect(store.prWatchByPr('acme/app#99')[0]?.pausedReason).toBe('item_closed')

      // Reactivating on new item 3 applies fresh headSha/draft and resets counters.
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
        headSha: 'bbb222',
        draft: false,
        lastEventId: store.get(i3.uid)!.lastEventId,
        now: NOW + 50
      })
      expect(reactivated.subscriptionChanged).toBe(true)
      expect(reactivated.watch).toMatchObject({
        itemUid: i3.uid,
        pausedReason: null,
        headSha: 'bbb222',
        draft: false,
        ciCycles: 0,
        commentWakes: 0
      })

      // Unchanged sync keeps subscriptionChanged=false; active owner reply flags subscriptionChanged=true
      // so state-trigger slot priority and shared-PR ownership both refresh cleanly.
      expect(store.prWatchSync({ itemUid: i3.uid }, NOW + 55).subscriptionChanged).toBe(false)
      store.ownerComment(i3.uid, 'single-bot reply', OWNER)
      const bumped = store.prWatchSync({ itemUid: i3.uid }, NOW + 60)
      expect(bumped.subscriptionChanged).toBe(true)
      expect(bumped.updatedWatches?.map((w) => w.botId)).toEqual([BOT.botId])

      // Stale candidate arm after item closes or loses bot ownership rejects cleanly;
      // explicit null headSha/draft clears stale metadata on item_closed reactivation.
      store.close(i3.uid, 'done', 'finished 3', BOT)
      store.prWatchSync({ itemUid: i3.uid }, NOW + 70)
      expect(
        store.prWatchArm({
          botId: BOT.botId,
          prSubject: 'acme/app#99',
          itemUid: i3.uid,
          chatId: 'chat-3',
          lastEventId: store.get(i3.uid)!.lastEventId,
          now: NOW + 75
        })
      ).toEqual({ watch: null, subscriptionChanged: false })
      const i4 = store.add(
        {
          ownerBotId: BOT.botId,
          chatId: 'chat-4',
          source: { kind: 'home', title: null },
          title: 'Item 4',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#99' }]
        },
        BOT
      )
      const cleared = store.prWatchArm({
        botId: BOT.botId,
        prSubject: 'acme/app#99',
        itemUid: i4.uid,
        chatId: 'stale-chat',
        headSha: null,
        draft: null,
        lastEventId: 0,
        now: NOW + 80
      })
      expect(cleared.subscriptionChanged).toBe(true)
      expect(cleared.watch).toMatchObject({
        itemUid: i4.uid,
        chatId: 'chat-4',
        headSha: null,
        draft: null
      })

      const botB = { kind: 'bot', botId: 'bot-b', chatId: 'chat-b' } as const
      const iB = store.add(
        {
          ownerBotId: botB.botId,
          chatId: 'chat-b',
          source: { kind: 'home', title: null },
          title: 'Bot B watch',
          status: 'working',
          links: [{ kind: 'pr', ref: 'acme/app#99' }]
        },
        botB
      )
      store.prWatchArm({
        botId: botB.botId,
        prSubject: 'acme/app#99',
        itemUid: iB.uid,
        chatId: 'chat-b',
        lastEventId: store.get(iB.uid)!.lastEventId,
        now: NOW + 100
      })
      store.ownerComment(i4.uid, 'take over PR 99', OWNER)
      const takeover = store.prWatchSync({ itemUid: i4.uid }, NOW + 200)
      expect(takeover.subscriptionChanged).toBe(true)
      expect(takeover.updatedWatches?.map((w) => w.botId)).toEqual([BOT.botId])
    } finally {
      store.dispose()
    }
  })
})
