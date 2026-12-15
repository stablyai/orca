import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AGENT_SESSION_ATTACHMENTS_DIR_NAME } from '../../shared/agent-session/agent-session-attachments'
import { botItemsChangeScope } from '../../shared/bots/bot-change-scope'
import { mergeNamedBotItems } from '../../shared/bots/bot-item-merge'
import { makeTestBotItem } from '../../shared/bots/bot-item.test-fixture'
import { BOT_ITEM_OWNER_DELETE_METHOD } from '../runtime/rpc/methods/bots-items-owner-delete'
import type { RpcContext } from '../runtime/rpc/core'
import SyncDatabase from '../sqlite/sync-database'
import { migrateSqliteSchema } from '../sqlite/sqlite-schema-write-floor'
import type { BotItemBotActor, BotItemOwnerActor } from './bot-items-input'
import { BOT_ITEMS_MIGRATIONS } from './bot-items-schema'
import { BotItemsStore } from './bot-items-store'

const BOT_A: BotItemBotActor = { kind: 'bot', botId: 'bot-a', chatId: 'chat-a' }
const BOT_B: BotItemBotActor = { kind: 'bot', botId: 'bot-b', chatId: 'chat-b' }
const OWNER: BotItemOwnerActor = { kind: 'owner' }

const stores: BotItemsStore[] = []
const dirs: string[] = []

afterEach(() => {
  stores.splice(0).forEach((store) => store.dispose())
  dirs.splice(0).forEach((dir) => rmSync(dir, { recursive: true, force: true }))
})

function openMemoryStore(): BotItemsStore {
  const store = BotItemsStore.open(':memory:')
  stores.push(store)
  return store
}

function seedItem(
  store: BotItemsStore,
  actor: BotItemBotActor,
  title: string,
  status: 'planned' | 'working' = 'working',
  links: { kind: 'dispatch' | 'pr' | 'automation' | 'file'; ref: string }[] = []
): string {
  return store.add(
    {
      ownerBotId: actor.botId,
      chatId: actor.chatId,
      source: { kind: 'home', title: null },
      title,
      status,
      links
    },
    actor
  ).uid
}

describe('BotItemsStore.ownerDelete', () => {
  it('deletes closed items and all associated rows atomically while preserving sibling items and monotonic numbers', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-delete-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    const store = BotItemsStore.open(path)
    stores.push(store)

    const upRoot = `/tmp/orca-uploads/${AGENT_SESSION_ATTACHMENTS_DIR_NAME}`
    const deadUpload = '11111111-1111-4111-8111-111111111111'
    const liveUpload = '22222222-2222-4222-8222-222222222222'

    const doneUid = seedItem(store, BOT_A, 'Finished task', 'working', [
      { kind: 'dispatch', ref: 'd-done' },
      { kind: 'pr', ref: 'acme/app#10' },
      { kind: 'automation', ref: 'a-done' },
      { kind: 'file', ref: '/w/done/a.ts' }
    ])
    const canceledUid = seedItem(store, BOT_A, 'Canceled task', 'working', [
      { kind: 'file', ref: '/w/canceled/b.ts' }
    ])
    const keptUid = seedItem(store, BOT_A, 'Open sibling', 'working', [
      { kind: 'dispatch', ref: 'd-keep' },
      { kind: 'pr', ref: 'acme/app#20' },
      { kind: 'automation', ref: 'a-keep' },
      { kind: 'file', ref: '/w/keep/c.ts' }
    ])

    // Seed waiting asks, PR watches, and owed attachment comments before closing.
    store.set(
      doneUid,
      {
        status: 'needs_you',
        ask: {
          context: 'Proceed?',
          questions: [{ prompt: 'Ship?', options: [{ label: 'Yes' }, { label: 'No' }] }]
        }
      },
      BOT_A
    )
    store.viewRows([doneUid], true)
    store.prWatchArm({
      botId: BOT_A.botId,
      prSubject: 'acme/app#10',
      itemUid: doneUid,
      chatId: BOT_A.chatId,
      lastEventId: 1,
      now: 100
    })
    store.prWatchArm({
      botId: BOT_A.botId,
      prSubject: 'acme/app#20',
      itemUid: keptUid,
      chatId: BOT_A.chatId,
      lastEventId: 1,
      now: 100
    })
    store.ownerComment(doneUid, 'Att', OWNER, [
      { path: `${upRoot}/${deadUpload}/a.png`, name: 'a.png', bytes: 10 }
    ])
    store.ownerComment(keptUid, 'Keep att', OWNER, [
      { path: `${upRoot}/${liveUpload}/b.png`, name: 'b.png', bytes: 10 }
    ])

    // Close the two target items; done item still holds an owed mail event.
    store.ownerStatus({ uids: [doneUid], to: 'done' }, OWNER)
    store.ownerStatus({ uids: [canceledUid], to: 'canceled', reason: 'No longer needed' }, OWNER)

    // Delete a newest closed item too to verify item numbers never get reused.
    const latestClosedUid = seedItem(store, BOT_A, 'Latest closed', 'working')
    const latestNumber = store.get(latestClosedUid)!.number
    store.ownerStatus({ uids: [latestClosedUid], to: 'done' }, OWNER)

    expect(store.ownerDelete([doneUid, canceledUid, latestClosedUid])).toEqual({
      deleted: [
        { uid: doneUid, ownerBotId: BOT_A.botId },
        { uid: canceledUid, ownerBotId: BOT_A.botId },
        { uid: latestClosedUid, ownerBotId: BOT_A.botId }
      ]
    })

    expect(store.get(doneUid)).toBeNull()
    expect(store.get(canceledUid)).toBeNull()
    expect(store.get(latestClosedUid)).toBeNull()
    expect(store.get(keptUid)?.title).toBe('Open sibling')

    // All associated tables have zero orphan rows for the deleted items.
    expect(store.links(doneUid)).toEqual([])
    expect(store.events(doneUid, 0, 50)).toEqual([])
    expect(store.prWatchByPr('acme/app#10')).toEqual([])
    expect(store.prWatchByPr('acme/app#20')).toHaveLength(1)
    expect(store.owedCommentAttachmentUploads(upRoot)).toEqual([liveUpload])
    expect(
      store.activeCleanupHolds({
        dispatches: ['d-done', 'd-keep'],
        prs: ['acme/app#10', 'acme/app#20'],
        automations: ['a-done', 'a-keep'],
        worktreePaths: ['/w/done', '/w/canceled', '/w/keep']
      })
    ).toMatchObject({
      dispatches: ['d-keep'],
      prs: ['acme/app#20'],
      automations: ['a-keep'],
      heldWorktreePaths: ['/w/keep']
    })

    // High-water mark prevents reusing deleted item numbers.
    expect(store.newestNumber()).toBe(latestNumber)
    const afterUid = seedItem(store, BOT_A, 'After delete', 'planned')
    expect(store.get(afterUid)!.number).toBe(latestNumber + 1)

    // Inspect raw SQLite tables directly to verify no orphan rows remain in side tables.
    const raw = new SyncDatabase(path)
    try {
      const deletedUids = JSON.stringify([doneUid, canceledUid, latestClosedUid])
      for (const [table, col] of [
        ['items', 'uid'],
        ['item_links', 'item_uid'],
        ['item_events', 'item_uid'],
        ['active_item_links', 'item_uid'],
        ['item_waiting_asks', 'item_uid'],
        ['bot_pr_watches', 'item_uid']
      ] as const) {
        const count = Number(
          raw
            .prepare(
              `SELECT COUNT(*) AS n FROM ${table} WHERE ${col} IN (SELECT value FROM json_each(?))`
            )
            .get(deletedUids)?.n ?? 0
        )
        expect(count, `orphan rows in ${table}`).toBe(0)
      }
    } finally {
      raw.close()
    }
  })

  it('refuses open items in every open status and rolls back mixed batches atomically', () => {
    const store = openMemoryStore()
    const closedUid = seedItem(store, BOT_A, 'Closed item', 'working', [
      { kind: 'file', ref: '/w/closed.ts' }
    ])
    store.ownerStatus({ uids: [closedUid], to: 'done' }, OWNER)

    const plannedUid = seedItem(store, BOT_A, 'Planned item', 'planned')
    const workingUid = seedItem(store, BOT_A, 'Working item', 'working')
    const waitingUid = seedItem(store, BOT_A, 'Waiting item', 'working')
    store.ownerStatus({ uids: [waitingUid], to: 'waiting', note: 'CI' }, OWNER)
    const needsYouUid = seedItem(store, BOT_A, 'Needs you item', 'working')
    store.set(needsYouUid, { status: 'needs_you', comment: 'Approve?' }, BOT_A)

    for (const openUid of [plannedUid, workingUid, waitingUid, needsYouUid]) {
      expect(() => store.ownerDelete([openUid])).toThrowError(
        expect.objectContaining({ code: 'item_open' })
      )
    }

    // Mixed batch [closed, open] rolls back completely: closed item stays untouched.
    expect(() => store.ownerDelete([closedUid, workingUid])).toThrowError(
      expect.objectContaining({ code: 'item_open' })
    )
    expect(store.get(closedUid)?.status).toBe('done')
    expect(store.links(closedUid)).toHaveLength(1)
    expect(store.events(closedUid, 0, 50).length).toBeGreaterThan(0)

    // Mixed batch [closed, missing] also rolls back completely.
    expect(() => store.ownerDelete([closedUid, 'no-such-uid'])).toThrowError(
      expect.objectContaining({ code: 'not_found' })
    )
    expect(store.get(closedUid)?.status).toBe('done')
  })

  it('refuses deletion on a read-only database', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-delete-ro-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    const initial = BotItemsStore.open(path)
    const uid = seedItem(initial, BOT_A, 'Closed', 'working')
    initial.ownerStatus({ uids: [uid], to: 'done' }, OWNER)
    initial.dispose()

    // Raise write floor above this build so the store opens read-only.
    const raw = new SyncDatabase(path)
    try {
      migrateSqliteSchema(raw, [
        ...BOT_ITEMS_MIGRATIONS,
        { raisesWriteFloor: true, sql: 'SELECT 1' }
      ])
    } finally {
      raw.close()
    }

    const ro = BotItemsStore.open(path)
    stores.push(ro)
    expect(ro.readOnly).toBe(true)
    expect(() => ro.ownerDelete([uid])).toThrowError(
      expect.objectContaining({ code: 'items_read_only' })
    )
    expect(ro.get(uid)?.status).toBe('done')
  })

  it('blocks pre-v9 writers via write_floor after deleting the highest-numbered item so numbers are never reused', () => {
    const dir = mkdtempSync(join(tmpdir(), 'orca-items-delete-floor-'))
    dirs.push(dir)
    const path = join(dir, 'bot-items.sqlite')
    const store = BotItemsStore.open(path)
    seedItem(store, BOT_A, 'Item 1', 'working')
    seedItem(store, BOT_A, 'Item 2', 'working')
    const thirdUid = seedItem(store, BOT_A, 'Item 3', 'working')
    expect(store.get(thirdUid)!.number).toBe(3)
    store.ownerStatus({ uids: [thirdUid], to: 'done' }, OWNER)
    store.ownerDelete([thirdUid], BOT_A.botId)
    store.dispose()

    // An older (pre-v9) build lacks item_number_seq and would allocate MAX(number)+1 = #3;
    // the raised write_floor forces it to open read-only and refuse writes.
    const olderDb = new SyncDatabase(path)
    try {
      expect(migrateSqliteSchema(olderDb, BOT_ITEMS_MIGRATIONS.slice(0, 8))).toBe('read-only')
      const olderStore = new BotItemsStore(olderDb, true, false)
      expect(() => seedItem(olderStore, BOT_A, 'From old build', 'planned')).toThrowError(
        expect.objectContaining({ code: 'items_read_only' })
      )
    } finally {
      olderDb.close()
    }

    // Reopening with this build allocates #4, never reusing deleted #3.
    const reopened = BotItemsStore.open(path)
    stores.push(reopened)
    const fourthUid = seedItem(reopened, BOT_A, 'Item 4', 'planned')
    expect(reopened.get(fourthUid)!.number).toBe(4)
  })

  it('re-checks ownerBotId inside the delete transaction to close reassignment TOCTOU races', () => {
    const store = openMemoryStore()
    const closedA = seedItem(store, BOT_A, 'Closed A', 'working')
    const closedB = seedItem(store, BOT_B, 'Closed B', 'working')
    store.ownerStatus({ uids: [closedA, closedB], to: 'done' }, OWNER)

    // Batch containing another bot's item rolls back completely inside the transaction.
    expect(() => store.ownerDelete([closedA, closedB], BOT_A.botId)).toThrowError(
      expect.objectContaining({ code: 'not_found' })
    )
    expect(store.get(closedA)?.status).toBe('done')
    expect(store.get(closedB)?.status).toBe('done')
  })
})

describe('bots.items.owner.delete RPC handler', () => {
  const deleteMethod = BOT_ITEM_OWNER_DELETE_METHOD

  function makeContext(store: BotItemsStore, caller: RpcContext['caller']) {
    const changed = vi.fn()
    const raw: unknown = {
      caller,
      runtime: {
        bots: { assertEnabled: () => {}, list: () => [] },
        botItems: { store: () => store, changed }
      }
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: narrow test context for bots.items.owner.delete handler.
    const context = raw as RpcContext
    return { context, changed }
  }

  it('enforces owner-only access, bot scoping, and broadcasts changed UIDs so cached lists drop deleted items', async () => {
    const store = openMemoryStore()
    const uidA = seedItem(store, BOT_A, 'Closed A', 'working')
    const uidB = seedItem(store, BOT_B, 'Closed B', 'working')
    store.ownerStatus({ uids: [uidA, uidB], to: 'done' }, OWNER)

    // Method must never be exposed on teammate share links.
    expect(deleteMethod.share).toBe('not-shared')

    // Agents / bot CLI callers (local CLI and paired-device agent CLI) are refused.
    for (const agentCaller of [
      { kind: 'local-cli' as const },
      { kind: 'paired-device' as const, deviceId: 'dev-1', agent: true as const }
    ]) {
      const agent = makeContext(store, agentCaller)
      await expect(
        deleteMethod.handler({ botId: BOT_A.botId, items: [uidA] }, agent.context)
      ).rejects.toThrow('Only your owner changes items this way, in Orca.')
    }
    expect(store.get(uidA)).not.toBeNull()

    // Cross-bot item deletion is refused with not_found.
    const owner = makeContext(store, { kind: 'desktop' })
    await expect(
      deleteMethod.handler({ botId: BOT_A.botId, items: [uidB] }, owner.context)
    ).rejects.toMatchObject({ code: 'not_found' })
    expect(store.get(uidB)).not.toBeNull()

    // Owner deleting a closed item removes it and broadcasts the change notice for list/walk updates.
    const res = await deleteMethod.handler({ botId: BOT_A.botId, items: [uidA] }, owner.context)
    expect(res).toEqual({ deleted: [uidA] })
    expect(store.get(uidA)).toBeNull()
    expect(owner.changed).toHaveBeenCalledWith([{ uid: uidA, ownerBotId: BOT_A.botId }])

    // Verify change scope -> named list merge drops the deleted item cleanly.
    const scope = botItemsChangeScope([{ uid: uidA, ownerBotId: BOT_A.botId }])
    expect(scope).toEqual({
      botIds: [BOT_A.botId],
      kinds: ['items'],
      itemUids: { [BOT_A.botId]: [uidA] }
    })
    const cached = {
      items: [
        makeTestBotItem(1, { uid: uidA, status: 'done', lastActivityAt: 100 }),
        makeTestBotItem(2, { uid: 'kept-uid', status: 'done', lastActivityAt: 90 })
      ],
      counts: { done: 2 },
      seenEventId: 'e5'
    }
    const afterMerge = mergeNamedBotItems(
      cached,
      { items: [], counts: { done: 1 }, seenEventId: 'e5' },
      scope!.itemUids![BOT_A.botId]!
    )
    expect(afterMerge.items.map((item) => item.uid)).toEqual(['kept-uid'])
    expect(afterMerge.counts).toEqual({ done: 1 })
  })
})
