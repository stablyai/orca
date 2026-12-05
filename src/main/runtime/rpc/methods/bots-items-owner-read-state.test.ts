import { afterEach, describe, expect, it, vi } from 'vitest'
import { isBotItemMarkUnread } from '../../../../shared/bots/bot-item-read-state'
import {
  ACTOR,
  BOT_ID,
  DAY_MS,
  editGate,
  openReadStateHost,
  type ReadStateHost
} from './bots-items-owner-read-state.test-fixture'

const hosts: ReadStateHost[] = []
afterEach(() => {
  vi.useRealTimers()
  hosts.splice(0).forEach((host) => host.dispose())
})

function host(options: { home?: boolean } = {}): ReadStateHost {
  const opened = openReadStateHost(options)
  hosts.push(opened)
  return opened
}

const e = (id: number) => `e${id}`

/** Waits until `call` reaches the held edit; a call that settles first (refused, or done without the edit) fails
 *  here with its own error instead of leaving the test waiting on the gate. */
async function untilHeld(gate: ReturnType<typeof editGate>, call: Promise<unknown>): Promise<void> {
  let held = false
  const reached = gate.entered.then(() => {
    held = true
  })
  const settled = call.then(
    () => {
      if (!held) {
        throw new Error('The call finished before reaching its edit')
      }
    },
    (error: unknown) => {
      if (!held) {
        throw error
      }
    }
  )
  await Promise.race([reached, settled])
}
const OWNER = { kind: 'owner' } as const

/** Whether the bot as saved shows this item unread. */
function unread(h: ReadStateHost, item: { uid: string; ol: number }): boolean {
  const bot = h.bot()
  return isBotItemMarkUnread(item.ol, bot.itemsSeen ?? 0, bot.itemActivityMarks?.[item.uid])
}

describe('the cursor is a watermark under the oldest unread item', () => {
  it('a visit stops below the oldest unread, a mark moves it, and a read goes once its item leaves (H1)', async () => {
    const h = host()
    const items = await h.needsYou(5)
    expect((await h.opened({})).seenEventId).toBe(e(items[0].ol - 1))
    expect(items.every((item) => unread(h, item))).toBe(true)

    const read0 = { [items[0].uid]: { seen: items[0].ol } }
    await h.mark({ marks: read0 })
    expect(h.bot().itemsSeen).toBe(items[1].ol - 1)
    // The cursor covers the read now, but it stays while its item needs you: a device whose open visit holds an
    // older cursor still reads the row by it.
    expect(h.bot().itemActivityMarks).toEqual(read0)

    await h.mark({ marks: { [items[2].uid]: { seen: items[2].ol } } })
    expect(h.bot().itemsSeen).toBe(items[1].ol - 1)
    expect(h.bot().itemActivityMarks).toEqual({
      ...read0,
      [items[2].uid]: { seen: items[2].ol }
    })
    // The blocker and the first read item leave Needs you: a visit with no marks moves past the other read item
    // and drops the gone item's mark.
    await h.remote.close(items[1].uid, 'done', undefined, ACTOR)
    await h.remote.close(items[0].uid, 'done', undefined, ACTOR)
    const reply = await h.opened({})
    expect(reply).toEqual({
      seenEventId: e(items[3].ol - 1),
      marks: { [items[2].uid]: { seen: items[2].ol } }
    })

    const rest = Object.fromEntries(items.slice(3).map((item) => [item.uid, { seen: item.ol }]))
    expect((await h.mark({ marks: rest })).seenEventId).toBe(e(await h.latest()))
  })

  it('stops at e0 under an item first touched at e1, and never under one only the owner touched (H2)', async () => {
    const h = host()
    // The first event in a new items file is e1: the bot made the item; the owner then moved it to Needs you.
    const { uid } = await h.remote.add(
      {
        ownerBotId: BOT_ID,
        chatId: ACTOR.chatId,
        source: { kind: 'chat', title: null },
        title: 'Pick a date',
        status: 'working',
        links: []
      },
      ACTOR
    )
    await h.remote.ownerStatus({ uids: [uid], to: 'needs_you' }, OWNER)
    const [row] = (await h.remote.needsYouSnapshot(BOT_ID)).rows
    expect(row.othersLastEventId).toBe(1)
    expect(await h.opened({})).toEqual({ seenEventId: 'e0', marks: {} })
    expect(h.savedCursors).toEqual([])

    // A row an older release kept with no event by anyone but the owner.
    h.sql('UPDATE items SET others_last_event_id = 0 WHERE uid = ?', uid)
    expect((await h.opened({})).seenEventId).toBe(e(await h.latest()))
  })

  it('passes snoozed, cleared and read items, never an idle unread one (H3)', async () => {
    const h = host()
    const [snoozed] = await h.needsYou(1)
    const [cleared, read, open] = await h.needsYou(3)
    // Untouched for weeks, still unread: it still counts.
    const [idle] = await h.needsYou(1, Date.now() - 30 * DAY_MS)
    await h.remote.ownerSnooze(
      {
        items: [{ uid: snoozed.uid, othersLastEventId: snoozed.ol }],
        until: Date.now() + DAY_MS
      },
      OWNER
    )
    await h.mark({
      marks: {
        [cleared.uid]: { cleared: cleared.ol },
        [read.uid]: { seen: read.ol }
      }
    })
    expect(h.bot().itemsSeen).toBe(open.ol - 1)
    expect(unread(h, open)).toBe(true)
    await h.mark({ marks: { [open.uid]: { seen: open.ol } } })
    expect(h.bot().itemsSeen).toBe(idle.ol - 1)
    expect(unread(h, idle)).toBe(true)
  })

  it('caps an explicit cursor at an item that woke, and never lowers it (H4)', async () => {
    const h = host()
    // Closed before the others, so the cursor can stop above e1 and below `woke`.
    const [done] = await h.needsYou(1)
    await h.remote.close(done.uid, 'done', undefined, ACTOR)
    const [woke, b, c] = await h.needsYou(3)
    await h.remote.ownerSnooze(
      {
        items: [{ uid: woke.uid, othersLastEventId: woke.ol }],
        until: Date.now() + DAY_MS
      },
      OWNER
    )
    await h.remote.ownerSnooze(
      { items: [{ uid: woke.uid, othersLastEventId: woke.ol }], until: null },
      OWNER
    )
    await h.mark({
      marks: { [b.uid]: { seen: b.ol }, [c.uid]: { seen: c.ol } }
    })
    expect((await h.opened({ seenEventId: e(c.ol) })).seenEventId).toBe(e(woke.ol - 1))
    expect(woke.ol - 1).toBeGreaterThan(1)
    expect((await h.opened({ seenEventId: e(1) })).seenEventId).toBe(e(woke.ol - 1))
    expect(h.bot().itemsSeen).toBe(woke.ol - 1)
    expect(unread(h, woke)).toBe(true)
  })

  it("lands an older client's Mark all read the same in either order (H5)", async () => {
    const finals: Pick<ReturnType<ReadStateHost['bot']>, 'itemsSeen' | 'itemActivityMarks'>[] = []
    for (const explicitFirst of [true, false]) {
      const h = host()
      const items = await h.needsYou(3)
      const latest = await h.latest()
      const marks = Object.fromEntries(items.map((item) => [item.uid, { seen: item.ol }]))
      if (explicitFirst) {
        await h.opened({ seenEventId: e(latest) })
        await h.mark({ marks })
      } else {
        await h.mark({ marks })
        await h.opened({ seenEventId: e(latest) })
      }
      // By item, not uid: each host makes its own.
      const saved = h.bot().itemActivityMarks ?? {}
      finals.push({
        itemsSeen: h.bot().itemsSeen,
        itemActivityMarks: Object.fromEntries(items.map((item, index) => [index, saved[item.uid]]))
      })
    }
    expect(finals[0]).toEqual(finals[1])
    expect(finals[0].itemActivityMarks).toEqual({ 0: { seen: 2 }, 1: { seen: 4 }, 2: { seen: 6 } })
  })
})

describe('Mark all read', () => {
  it('reads every counted item up to through, keeps a clear, and keeps what is newer (H6, H12c)', async () => {
    const h = host()
    const [x, y, z] = await h.needsYou(3)
    // Host-only marks: an Unread on X, a clear on Y, an Unread on Z above `through`.
    await h.mark({
      marks: {
        [x.uid]: { unread: x.ol },
        [y.uid]: { cleared: y.ol },
        [z.uid]: { unread: z.ol }
      }
    })
    const reply = await h.opened({ readAll: { through: e(y.ol) } })
    expect(reply).toEqual({
      seenEventId: e(z.ol - 1),
      marks: {
        [x.uid]: { seen: x.ol },
        [y.uid]: { cleared: y.ol, seen: y.ol },
        [z.uid]: { unread: z.ol }
      }
    })
    expect([unread(h, x), unread(h, y), unread(h, z)]).toEqual([false, false, true])

    // A later Unread stays; a newer event on a read item is unread again.
    await h.mark({ marks: { [x.uid]: { unread: x.ol } } })
    expect(unread(h, x)).toBe(true)
    await h.remote.comment(y.uid, 'One more thing', ACTOR)
    const rows = (await h.remote.needsYouSnapshot(BOT_ID)).rows
    const yNow = rows.find((row) => row.uid === y.uid)!.othersLastEventId
    expect(yNow).toBeGreaterThan(y.ol)
    expect(unread(h, { uid: y.uid, ol: yNow })).toBe(true)
  })

  it('refuses with item_changed and changes nothing when every snapshot collides (H12c)', async () => {
    const h = host()
    const [x, y, z] = await h.needsYou(3)
    await h.mark({ marks: { [x.uid]: { unread: x.ol } } })
    const before = { ...h.bot() }
    const saves = h.savedCursors.length
    h.beforeEdit.run = () => h.unsettle()
    await expect(h.opened({ readAll: { through: e(y.ol) } })).rejects.toMatchObject({
      code: 'item_changed'
    })
    expect(h.savedCursors).toHaveLength(saves)
    expect(h.bot()).toEqual(before)
    expect(h.reads.pendingReconciles).toBe(0)
    h.beforeEdit.run = null

    // An Unread above `through` stays through a fresh Mark all read; a covered one queued before it is read.
    await h.mark({ marks: { [z.uid]: { unread: z.ol } } })
    await h.opened({ readAll: { through: e(y.ol) } })
    expect(h.bot().itemActivityMarks).toEqual({
      [x.uid]: { seen: x.ol },
      [y.uid]: { seen: y.ol },
      [z.uid]: { unread: z.ol }
    })
    expect(unread(h, x)).toBe(false)
    expect(unread(h, z)).toBe(true)
  })

  it.each(['e0', 'e1.5', 'e9007199254740992', 'x'])(
    'refuses through %s before reading or writing anything (H6)',
    async (through) => {
      const h = host()
      await h.needsYou(1)
      const reads = h.snapshots()
      await expect(h.opened({ readAll: { through } })).rejects.toMatchObject({
        code: 'invalid_argument'
      })
      expect(h.snapshots()).toBe(reads)
      expect(h.savedCursors).toEqual([])
    }
  )

  it('refuses readAll with seenEventId (H6)', async () => {
    const h = host()
    await h.needsYou(1)
    await expect(h.opened({ seenEventId: 'e5', readAll: { through: 'e5' } })).rejects.toMatchObject(
      { code: 'invalid_argument' }
    )
    expect(h.savedCursors).toEqual([])
  })

  it("refuses a Mark all read older than its own client's applied call (H16)", async () => {
    const h = host()
    const [x, y] = await h.needsYou(2)
    await h.mark({
      marks: { [x.uid]: { unread: x.ol } },
      intent: { client: 'win-1', seq: 5 }
    })
    const saves = h.savedCursors.length
    await expect(
      h.opened({
        readAll: { through: e(y.ol) },
        intent: { client: 'win-1', seq: 4 }
      })
    ).rejects.toMatchObject({ code: 'item_changed' })
    expect(h.savedCursors).toHaveLength(saves)
    expect(unread(h, x)).toBe(true)

    await h.opened({
      readAll: { through: e(x.ol) },
      intent: { client: 'phone', seq: 1 }
    })
    expect(unread(h, x)).toBe(false)
    await h.mark({
      marks: { [x.uid]: { unread: x.ol } },
      intent: { client: 'win-1', seq: 6 }
    })
    await h.opened({
      readAll: { through: e(y.ol) },
      intent: { client: 'win-1', seq: 7 }
    })
    expect([unread(h, x), unread(h, y)]).toEqual([false, false])
    expect(h.bot().itemsSeen).toBe(await h.latest())
  })

  it("refuses a mark no newer than its own client's applied call, so a late Read never replaces a later Unread (H16)", async () => {
    const h = host()
    const [x, y] = await h.needsYou(2)
    await h.mark({ marks: { [x.uid]: { unread: x.ol } }, intent: { client: 'win-1', seq: 5 } })
    const saves = h.savedCursors.length
    for (const seq of [4, 5]) {
      await expect(
        h.mark({ marks: { [x.uid]: { seen: x.ol } }, intent: { client: 'win-1', seq } })
      ).rejects.toMatchObject({ code: 'item_changed' })
    }
    expect(h.savedCursors).toHaveLength(saves)
    expect(unread(h, x)).toBe(true)

    // Another client's call, and this client's next one, apply.
    await h.mark({ marks: { [y.uid]: { seen: y.ol } }, intent: { client: 'phone', seq: 1 } })
    expect(unread(h, y)).toBe(false)
    await h.mark({ marks: { [x.uid]: { seen: x.ol } }, intent: { client: 'win-1', seq: 6 } })
    expect(unread(h, x)).toBe(false)
  })

  it('keeps the fence for the 8 clients advanced last, whatever their ids, across saves (H16)', async () => {
    const h = host()
    const [x] = await h.needsYou(1)
    const clients = ['__proto__', '1', 'constructor', '9', 'win', '2', 'phone', 'toString']
    for (const client of clients) {
      await h.mark({ marks: {}, intent: { client, seq: 1 } })
    }
    // `__proto__` and `1` call again, then a ninth client: the one advanced longest ago is dropped.
    await h.mark({ marks: { [x.uid]: { unread: x.ol } }, intent: { client: '__proto__', seq: 2 } })
    await h.mark({ marks: {}, intent: { client: '1', seq: 2 } })
    await h.mark({ marks: {}, intent: { client: 'new', seq: 1 } })
    for (const client of ['__proto__', '1']) {
      await expect(
        h.opened({ readAll: { through: e(x.ol) }, intent: { client, seq: 2 } })
      ).rejects.toMatchObject({ code: 'item_changed' })
    }
    expect(unread(h, x)).toBe(true)
    await h.opened({ readAll: { through: e(x.ol) }, intent: { client: 'constructor', seq: 1 } })
    expect(unread(h, x)).toBe(false)
  })
})

describe('concurrent edits and retention', () => {
  it('unions concurrent marks, never lowers the cursor, and writes nothing for a no-op (H7)', async () => {
    const h = host()
    const [a, b, c, d] = await h.needsYou(4)
    await Promise.all([
      h.mark({ marks: { [b.uid]: { seen: b.ol } } }),
      h.remote.comment(d.uid, 'Meanwhile', ACTOR),
      h.mark({ marks: { [c.uid]: { seen: c.ol } } }),
      h.opened({})
    ])
    expect(h.bot().itemsSeen).toBe(a.ol - 1)
    expect(h.bot().itemActivityMarks).toEqual({
      [b.uid]: { seen: b.ol },
      [c.uid]: { seen: c.ol }
    })
    expect(h.savedCursors).toEqual([...h.savedCursors].sort((left, right) => left - right))
    const saves = h.savedCursors.length
    await h.mark({ marks: { [b.uid]: { seen: b.ol } } })
    await h.opened({})
    expect(h.savedCursors).toHaveLength(saves)
  })

  // Seeds 502 items through the real bots DB worker, one write per event: slow on a loaded runner.
  it('keeps 500 marks above an unopened item, dropping the lowest read first (H8)', async () => {
    const h = host()
    const items = await h.needsYou(502)
    const read = items.slice(1)
    await h.mark({
      marks: Object.fromEntries(read.slice(0, 500).map((item) => [item.uid, { seen: item.ol }]))
    })
    await h.mark({ marks: { [read[500].uid]: { seen: read[500].ol } } })
    const marks = h.bot().itemActivityMarks ?? {}
    expect(Object.keys(marks)).toHaveLength(500)
    expect(marks[items[1].uid]).toBeUndefined()
    expect(h.bot().itemsSeen).toBe(items[0].ol - 1)
  }, 60_000)

  // Seeds 1,200 items through the real bots DB worker, one write per event: slow on a loaded runner.
  it('a new client reads 1,200 items with one Mark all read, marks before or after (H9a)', async () => {
    const h = host()
    const items = await h.needsYou(1200)
    const newest = Object.fromEntries(
      items.slice(-500).map((item) => [item.uid, { seen: item.ol }])
    )
    await h.mark({ marks: newest })
    expect(Object.keys(h.bot().itemActivityMarks ?? {}).length).toBeLessThanOrEqual(500)
    const reply = await h.opened({ readAll: { through: e(items[1199].ol) } })
    expect(reply.seenEventId).toBe(e(await h.latest()))
    // Every read is covered; the newest 500 stay for a device whose open visit holds an older cursor.
    expect(Object.keys(reply.marks).sort()).toEqual(Object.keys(newest).sort())
    expect(items.some((item) => unread(h, item))).toBe(false)
    const saves = h.savedCursors.length
    await h.mark({ marks: newest })
    expect(h.savedCursors).toHaveLength(saves)
  }, 120_000)

  // Seeds 1,200 items and marks them in chunks through the real bots DB worker: slow on a loaded runner.
  it("an older client's newest-first chunks over 1,200 items leave the middle unread until repeated (H9b)", async () => {
    const h = host()
    const items = await h.needsYou(1200)
    const seen = (slice: typeof items) =>
      Object.fromEntries(slice.map((item) => [item.uid, { seen: item.ol }]))
    await h.mark({ marks: seen(items.slice(700)) })
    await h.mark({ marks: seen(items.slice(200, 700)) })
    await h.mark({ marks: seen(items.slice(0, 200)) })
    await h.opened({ seenEventId: e(await h.latest()) })
    expect(h.bot().itemsSeen).toBe(items[200].ol - 1)
    expect(Object.keys(h.bot().itemActivityMarks ?? {})).toHaveLength(500)
    expect(items.map((item) => unread(h, item))).toEqual(
      items.map((_, index) => index >= 200 && index < 700)
    )

    await h.mark({ marks: seen(items.slice(200, 700)) })
    expect(items.some((item) => unread(h, item))).toBe(false)
    expect(h.bot().itemsSeen).toBe(await h.latest())
  }, 120_000)
})

describe('a snapshot judged at apply time', () => {
  it('a snooze that ends while the edit waits in the queue blocks the cursor (H11)', async () => {
    const h = host()
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: start })
    const [woken, other] = await h.needsYou(2)
    await h.remote.ownerSnooze(
      {
        items: [{ uid: woken.uid, othersLastEventId: woken.ol }],
        until: start + 1000
      },
      OWNER
    )
    const gate = editGate()
    h.beforeEdit.run = gate.wait
    const visit = h.opened({})
    await untilHeld(gate, visit)
    vi.setSystemTime(start + 2000)
    gate.release()
    expect((await visit).seenEventId).toBe(e(woken.ol - 1))
    expect(unread(h, other)).toBe(true)
  })

  it('Mark all read reads an item that woke while it waited, when it is at or below through (H6d)', async () => {
    const h = host()
    const start = Date.now()
    vi.useFakeTimers({ toFake: ['Date'], now: start })
    const [woken, shown] = await h.needsYou(2)
    // Unread by hand, then snoozed: a snapshot taken before it wakes would leave the Unread alone.
    await h.mark({ marks: { [woken.uid]: { unread: woken.ol } } })
    await h.remote.ownerSnooze(
      { items: [{ uid: woken.uid, othersLastEventId: woken.ol }], until: start + 1000 },
      OWNER
    )
    const gate = editGate()
    h.beforeEdit.run = gate.wait
    // The click showed only `shown`; the snoozed item's event is older.
    const readAll = h.opened({ readAll: { through: e(shown.ol) } })
    await untilHeld(gate, readAll)
    vi.setSystemTime(start + 2000)
    gate.release()
    expect(await readAll).toEqual({
      seenEventId: e(await h.latest()),
      marks: { [woken.uid]: { seen: woken.ol }, [shown.uid]: { seen: shown.ol } }
    })
    expect([unread(h, woken), unread(h, shown)]).toEqual([false, false])
  })

  it('an unsnooze between the snapshot and the edit retries on a fresh snapshot (H12a)', async () => {
    const h = host()
    const [woken] = await h.needsYou(2)
    await h.remote.ownerSnooze(
      {
        items: [{ uid: woken.uid, othersLastEventId: woken.ol }],
        until: Date.now() + DAY_MS
      },
      OWNER
    )
    const gate = editGate()
    h.beforeEdit.run = gate.wait
    const visit = h.opened({})
    await untilHeld(gate, visit)
    h.beforeEdit.run = null
    await h.remote.ownerSnooze(
      { items: [{ uid: woken.uid, othersLastEventId: woken.ol }], until: null },
      OWNER
    )
    gate.release()
    expect((await visit).seenEventId).toBe(e(woken.ol - 1))
  })

  it("an unsnooze while the update writes the bot's home saves nothing stale and retries on a fresh snapshot", async () => {
    const h = host({ home: true })
    const [woken] = await h.needsYou(2)
    await h.remote.ownerSnooze(
      {
        items: [{ uid: woken.uid, othersLastEventId: woken.ol }],
        until: Date.now() + DAY_MS
      },
      OWNER
    )
    const gate = editGate()
    h.beforeHomeWrite.run = gate.wait
    const visit = h.opened({})
    await untilHeld(gate, visit)
    h.beforeHomeWrite.run = null
    await h.remote.ownerSnooze(
      { items: [{ uid: woken.uid, othersLastEventId: woken.ol }], until: null },
      OWNER
    )
    gate.release()
    expect((await visit).seenEventId).toBe(e(woken.ol - 1))
    expect(h.savedCursors.every((cursor) => cursor < woken.ol)).toBe(true)
  })

  it('a mark that never gets a consistent snapshot keeps its marks and leaves the cursor (H12b)', async () => {
    const h = host()
    const [a, b] = await h.needsYou(2)
    h.beforeEdit.run = () => h.unsettle()
    const reply = await h.mark({ marks: { [b.uid]: { seen: b.ol } } })
    expect(reply).toEqual({
      seenEventId: e(0),
      marks: { [b.uid]: { seen: b.ol } }
    })
    expect(h.reads.pendingReconciles).toBe(1)
    h.beforeEdit.run = null
    await h.opened({})
    expect(h.reads.pendingReconciles).toBe(0)
    expect(h.bot().itemsSeen).toBe(a.ol - 1)
  })
})

it('keeps a manual unread on a snoozed and an idle item, and drops it once the item closes (H13)', async () => {
  const h = host()
  const [idle] = await h.needsYou(1, Date.now() - 6 * DAY_MS)
  const [snoozed, open] = await h.needsYou(2)
  await h.mark({
    marks: {
      [idle.uid]: { unread: idle.ol },
      [snoozed.uid]: { unread: snoozed.ol }
    }
  })
  await h.remote.ownerSnooze(
    {
      items: [{ uid: snoozed.uid, othersLastEventId: snoozed.ol }],
      until: Date.now() + DAY_MS
    },
    OWNER
  )
  await h.mark({ marks: { [open.uid]: { seen: open.ol } } })
  await h.opened({})
  expect(h.bot().itemActivityMarks).toEqual({
    [idle.uid]: { unread: idle.ol },
    [snoozed.uid]: { unread: snoozed.ol },
    [open.uid]: { seen: open.ol }
  })
  await h.remote.close(snoozed.uid, 'done', undefined, ACTOR)
  await h.opened({})
  expect(h.bot().itemActivityMarks).toEqual({
    [idle.uid]: { unread: idle.ol },
    [open.uid]: { seen: open.ol }
  })
})

const CANCELS = ['stop', 'botDeleted', 'storeClosed'] as const
it.each(
  CANCELS.flatMap((trigger) => [
    { trigger, at: 'its edit' },
    { trigger, at: "its home's write" }
  ])
)(
  'a reconcile held in the bot update queue at $at writes nothing once $trigger runs meanwhile (H15)',
  async ({ trigger, at }) => {
    const atHomeWrite = at === "its home's write"
    const h = host({ home: atHomeWrite })
    const [x] = await h.needsYou(1)
    // Every snapshot collides: the mark lands without one, and a reconcile is left to move the cursor.
    h.beforeEdit.run = () => h.unsettle()
    await h.mark({ marks: { [x.uid]: { seen: x.ol } } })
    expect(h.reads.pendingReconciles).toBe(1)
    const saved = { ...h.bot() }
    const saves = h.savedCursors.length
    const notices = h.notices()

    // The reconcile's try, inside the bot's queued update, after its snapshot: before its edit, or after it while
    // the update writes the bot's home.
    const gate = editGate()
    h.beforeEdit.run = atHomeWrite ? null : gate.wait
    h.beforeHomeWrite.run = atHomeWrite ? gate.wait : null
    await gate.entered
    h.beforeEdit.run = null
    h.beforeHomeWrite.run = null
    if (trigger === 'stop') {
      h.reads.stop()
    } else if (trigger === 'botDeleted') {
      h.reads.botDeleted(BOT_ID)
    } else {
      h.reads.storeClosed()
    }
    gate.release()
    // Queued behind the held update, so that one has finished.
    await h.controller.update(BOT_ID, () => null)
    expect(h.savedCursors).toHaveLength(saves)
    expect(h.bot()).toEqual(saved)
    expect(h.notices()).toBe(notices)
    expect(h.reads.pendingReconciles).toBe(0)
  }
)
