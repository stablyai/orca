// `bots.items.owner.mark` with `prune`: a device names items whose marks it thinks decide nothing; the host judges
// every mark by its own Needs you snapshot at the write, and says when a call landed without one.
import { afterEach, expect, it, vi } from 'vitest'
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

function host(options: { snapshotTimeoutMs?: number } = {}): ReadStateHost {
  const opened = openReadStateHost(options)
  hosts.push(opened)
  return opened
}

const e = (id: number) => `e${id}`
const NOW = 1_800_000_000_000
const OWNER = { kind: 'owner' } as const

it("drops a gone item's marks, a passed unread and an older read, keeping what still decides a row", async () => {
  const h = host()
  const [asking, moved, answered, restored] = await h.needsYou(4)
  h.seedBot({
    itemActivityMarks: {
      [asking.uid]: { unread: asking.ol },
      [moved.uid]: { seen: moved.ol, unread: moved.ol },
      [answered.uid]: { cleared: answered.ol },
      deleted: { seen: 1 },
      // Marked read again at the same event after an unread: as it was, and still current.
      [restored.uid]: { seen: restored.ol, unread: restored.ol }
    }
  })
  await h.remote.comment(moved.uid, 'One more thing', ACTOR)
  await h.remote.close(answered.uid, 'done', undefined, ACTOR)
  const reply = await h.mark({
    marks: {},
    prune: [asking.uid, moved.uid, answered.uid, 'deleted', restored.uid]
  })
  expect(reply.marks).toEqual({
    [asking.uid]: { unread: asking.ol },
    [restored.uid]: { seen: restored.ol, unread: restored.ol }
  })
  expect(reply).not.toHaveProperty('pruneUnverified')
})

it('keeps a manual unread on a snoozed item a device asks to prune, and on one it no longer holds snoozed (H13)', async () => {
  // A fixed clock: the snooze is judged against it, never the wall clock.
  vi.useFakeTimers({ toFake: ['Date'], now: NOW })
  const h = host()
  const [shown, snoozed] = await h.needsYou(2)
  await h.mark({
    marks: { [shown.uid]: { unread: shown.ol }, [snoozed.uid]: { unread: snoozed.ol } }
  })
  await h.remote.ownerSnooze(
    { items: [{ uid: snoozed.uid, othersLastEventId: snoozed.ol }], until: NOW + DAY_MS },
    OWNER
  )
  const reply = await h.mark({ marks: {}, prune: [shown.uid, snoozed.uid] })
  expect(reply.marks).toEqual({
    [shown.uid]: { unread: shown.ol },
    [snoozed.uid]: { unread: snoozed.ol }
  })
})

it("keeps a read the bot's cursor covers while its item needs you, though a device asks to prune it", async () => {
  const h = host()
  const [x] = await h.needsYou(1)
  await h.mark({ marks: { [x.uid]: { seen: x.ol } } })
  expect(h.bot().itemsSeen).toBe(await h.latest())
  const reply = await h.mark({ marks: {}, prune: [x.uid] })
  expect(reply.marks).toEqual({ [x.uid]: { seen: x.ol } })
  // Another device's open visit still holds the cursor from before x was read: x stays read there.
  expect(isBotItemMarkUnread(x.ol, x.ol - 1, h.bot().itemActivityMarks?.[x.uid])).toBe(false)
})

it('never prunes an item the same call writes, and lands the edits unverified when every snapshot collides', async () => {
  const h = host()
  const [x, z] = await h.needsYou(2)
  await h.remote.close(x.uid, 'done', undefined, ACTOR)
  // x left Needs you, but this call writes it: the caller decides it.
  const kept = await h.mark({ marks: { [x.uid]: { cleared: x.ol } }, prune: [x.uid] })
  expect(kept.marks).toEqual({ [x.uid]: { cleared: x.ol } })
  expect(kept).not.toHaveProperty('pruneUnverified')

  h.seedBot({ itemActivityMarks: { [z.uid]: { seen: 1 } } })
  h.beforeEdit.run = () => h.writes.bump()
  const landed = await h.mark({ marks: { [x.uid]: { cleared: x.ol + 1 } }, prune: [z.uid] })
  expect(landed).toMatchObject({ pruneUnverified: true })
  expect(landed.marks).toEqual({ [x.uid]: { cleared: x.ol + 1 }, [z.uid]: { seen: 1 } })
  expect(h.reads.pendingReconciles).toBe(1)
})

it('lands a mark unpruned when its snapshot is too slow, and reads no other for the bot until it answers', async () => {
  const h = host({ snapshotTimeoutMs: 50 })
  const [x] = await h.needsYou(1)
  h.seedBot({ itemActivityMarks: { gone: { seen: 1 } } })
  const held = editGate()
  h.beforeSnapshot.run = held.wait
  const reply = await h.mark({ marks: { [x.uid]: { seen: x.ol } }, prune: ['gone'] })
  expect(reply).toEqual({
    seenEventId: e(0),
    marks: { gone: { seen: 1 }, [x.uid]: { seen: x.ol } },
    pruneUnverified: true
  })
  expect(h.reads.pendingReconciles).toBe(1)

  // While the worker still holds that read, another call queues no second one behind it, and the bot's other
  // writes never wait on it.
  h.beforeSnapshot.run = null
  const reads = h.snapshots()
  expect(await h.mark({ marks: {}, prune: ['gone'] })).toMatchObject({ pruneUnverified: true })
  expect(h.snapshots()).toBe(reads)
  await h.controller.update(BOT_ID, { name: 'Docs' })
  expect(h.bot().name).toBe('Docs')

  // The late snapshot answers: it writes nothing, its try long settled.
  const before = h.bot()
  const saves = h.savedCursors.length
  held.release()
  await vi.waitFor(() => expect(h.answeredSnapshots()).toBe(h.snapshots()))
  expect(h.savedCursors).toHaveLength(saves)
  expect(h.bot()).toEqual(before)

  // Answered, the next call reads a fresh snapshot and prunes.
  expect(await h.mark({ marks: {}, prune: ['gone'] })).not.toHaveProperty('pruneUnverified')
  expect(h.bot().itemActivityMarks).toEqual({ [x.uid]: { seen: x.ol } })
  expect(h.bot().itemsSeen).toBe(await h.latest())
})

it('refuses a Mark all read whose snapshot is too slow with item_changed, changing nothing', async () => {
  const h = host({ snapshotTimeoutMs: 50 })
  const [x] = await h.needsYou(1)
  await h.mark({ marks: { [x.uid]: { unread: x.ol } } })
  const before = h.bot()
  const saves = h.savedCursors.length
  const held = editGate()
  h.beforeSnapshot.run = held.wait
  await expect(h.opened({ readAll: { through: e(x.ol) } })).rejects.toMatchObject({
    code: 'item_changed'
  })
  expect(h.savedCursors).toHaveLength(saves)
  expect(h.bot()).toEqual(before)
  expect(h.reads.pendingReconciles).toBe(0)
  held.release()
})

it('lands a mark unpruned when its snapshot read fails', async () => {
  const h = host()
  await h.needsYou(1)
  h.seedBot({ itemActivityMarks: { gone: { seen: 1 } } })
  h.beforeSnapshot.run = () => {
    throw new Error('items store gone')
  }
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  const reply = await h.mark({ marks: {}, prune: ['gone'] })
  expect(reply).toMatchObject({ marks: { gone: { seen: 1 } }, pruneUnverified: true })
})

it('collides when the profile switches between the snapshot and the write, and retries on a fresh snapshot', async () => {
  const h = host()
  const [x] = await h.needsYou(1)
  let switched = false
  h.beforeEdit.run = () => {
    if (!switched) {
      switched = true
      h.profile.value = '/profiles/b'
    }
  }
  const reads = h.snapshots()
  const reply = await h.mark({ marks: { [x.uid]: { seen: x.ol } } })
  expect(h.snapshots()).toBe(reads + 2)
  expect(reply.seenEventId).toBe(e(await h.latest()))
})
