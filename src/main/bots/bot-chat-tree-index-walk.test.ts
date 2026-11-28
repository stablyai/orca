// The chat-tree index's rebuild walks a bot's Dispatch history on the orchestration reader thread: the
// real reader client, request queue and thread handler run here behind the same asynchronous boundary.
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  CHAT,
  cleanupWalkHarnesses,
  frontierQueries,
  insertDispatch,
  openDb,
  turn,
  walkHarness as harness
} from './bot-chat-tree-index-walk.test-fixture'
import { makeTestBot } from './bot.test-fixture'

afterEach(cleanupWalkHarnesses)

describe('BotChatTreeIndex: the Dispatch walk runs off the main thread', () => {
  it("builds a bot's base with no frontier query on main's connection", async () => {
    const h = harness()
    const dispatch = insertDispatch(h.db, CHAT)
    const prepare = vi.spyOn(h.db.db, 'prepare')
    // The walk on main issues the frontier query, so the spy would see it.
    h.db.listDispatchLinksCreatedByAny({ orcaSessionIds: [CHAT], paneKeys: [] })
    expect(frontierQueries(prepare)).toBe(1)
    prepare.mockClear()

    const build = await h.index.base(h.bot)

    expect(build.placement.has(dispatch)).toBe(true)
    expect(frontierQueries(prepare)).toBe(0)
    expect(h.walksOfBot()).toHaveLength(1)
    expect(h.walks.every((walk) => walk.read === 'dispatchLinkWalk')).toBe(true)
  })

  it('re-applies a Dispatch changed while the walk was in flight', async () => {
    const h = harness()
    const before = insertDispatch(h.db, CHAT)
    h.hold()
    const reading = h.index.base(h.bot)
    await h.walkArrived(1)
    // After the walk's snapshot: only the by-id replay can place it.
    const during = insertDispatch(h.db, CHAT)
    await turn()
    h.release()

    const build = await reading
    expect(build.placement.has(before)).toBe(true)
    expect(build.placement.has(during)).toBe(true)
    expect(h.index.botOfDispatch(during)).toBe(h.bot.id)
    expect(h.walksOfBot()).toHaveLength(1)
  })

  it('drops a walk a removal landed during, and walks again', async () => {
    const h = harness()
    const removed = insertDispatch(h.db, CHAT)
    const kept = insertDispatch(h.db, CHAT)
    h.hold()
    const reading = h.index.base(h.bot)
    await h.walkArrived(1)
    h.db.db.prepare('DELETE FROM dispatch_contexts WHERE id = ?').run(removed)
    await turn()
    h.release()

    const build = await reading
    expect(h.walksOfBot()).toHaveLength(2)
    expect(build.placement.has(removed)).toBe(false)
    expect(build.placement.has(kept)).toBe(true)
    expect(h.notices).toContainEqual({ kinds: ['workers'] })
  })

  it('shares one walk among concurrent reads of the same bot', async () => {
    const h = harness()
    insertDispatch(h.db, CHAT)
    h.setBots([h.bot, h.other])
    h.hold()
    const first = h.index.base(h.bot)
    const second = h.index.base(h.bot)
    // A never-read bot's background read, as a notice asks for, joins it too.
    expect(h.index.readEveryBot()).toBe(false)
    await h.walkArrived(1)
    await turn()
    expect(h.walksOfBot()).toHaveLength(1)
    h.release()

    const [a, b] = await Promise.all([first, second])
    expect(a).toBe(b)
    expect(h.walksOfBot()).toHaveLength(1)
  })

  it('keeps the last base on a timed-out walk, walks nothing on main, and tells no one', async () => {
    // Only timeouts are faked, so a walk times out exactly when the test says; the in-process thread
    // still answers on its own turn. Only the walk has the short budget.
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
    const h = harness({ walkTimeoutMs: 50 })
    const dispatch = insertDispatch(h.db, CHAT)
    const last = await h.index.base(h.bot)
    h.index.lookAroundChanged()
    const prepare = vi.spyOn(h.db.db, 'prepare')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    // Answers never come back: each walk times out.
    h.hold()
    const noticesBefore = h.notices.length

    const timingOut = h.index.base(h.bot)
    await h.walkArrived(2)
    await vi.advanceTimersByTimeAsync(50)
    expect(await timingOut).toBe(last)
    expect(h.walksOfBot()).toHaveLength(2)
    // Within the backoff: the last base stands and no walk is asked for, so no failure loop.
    expect(await h.index.base(h.bot)).toBe(last)
    expect(h.walksOfBot()).toHaveLength(2)
    expect(frontierQueries(prepare)).toBe(0)
    expect(h.notices).toHaveLength(noticesBefore)
    // A bot never read has no base to fall back on: its read fails, and a notice's read says so.
    const unread = makeTestBot({ id: 'bot-3', folderWorkspaceId: 'home-3' })
    h.setBots([h.bot, unread])
    const refused = expect(h.index.base(unread)).rejects.toThrow()
    await vi.advanceTimersByTimeAsync(50)
    await refused
    expect(h.index.readEveryBot()).toBe(false)
    expect(h.notices).toHaveLength(noticesBefore)

    // Past the backoff, the base is still marked to rebuild: the next read walks again (once the
    // timed-out thread has retired: a read refused while it retires is asked again until one lands).
    h.release()
    await vi.waitFor(() =>
      h.client.read(h.db, 'connectorWorkerCandidates', { sessionIds: [], now: 0 })
    )
    h.advance(60_000)
    const rebuilt = await h.index.base(h.bot)
    expect(h.walksOfBot()).toHaveLength(3)
    expect(rebuilt).not.toBe(last)
    expect(rebuilt.placement.has(dispatch)).toBe(true)
    expect(frontierQueries(prepare)).toBe(0)
    warn.mockRestore()
    error.mockRestore()
  })

  it('keeps nothing from a walk that lands after its bot was removed', async () => {
    const h = harness()
    const dispatch = insertDispatch(h.db, CHAT)
    h.hold()
    const reading = h.index.base(h.bot)
    await h.walkArrived(1)
    h.setBots([h.other])
    h.release()

    expect((await reading).placement.has(dispatch)).toBe(true)
    expect(h.index.botOfDispatch(dispatch)).toBeNull()
  })

  it('walks the new database when the database swapped during the walk', async () => {
    const h = harness()
    const old = insertDispatch(h.db, CHAT)
    const next = openDb()
    const fresh = insertDispatch(next.db, CHAT)
    h.hold()
    const reading = h.index.base(h.bot)
    await h.walkArrived(1)
    h.swapDb(next.db)
    h.release()

    const build = await reading
    expect(h.walks.map((walk) => walk.path)).toEqual([h.walks[0]!.path, next.path])
    expect(build.placement.has(fresh)).toBe(true)
    expect(build.placement.has(old)).toBe(false)
    // The base walked from the new database was kept as good: no third walk.
    expect(await h.index.base(h.bot)).toBe(build)
    expect(h.walks).toHaveLength(2)
  })

  it('ignores walks that land after dispose, and a closed reader rejects only its own reads', async () => {
    const h = harness()
    const dispatch = insertDispatch(h.db, CHAT)
    h.hold()
    const landing = h.index.base(h.bot)
    await h.walkArrived(1)
    const told = h.notices.length
    h.index.dispose()
    h.release()
    expect((await landing).placement.has(dispatch)).toBe(true)
    expect(h.index.botOfDispatch(dispatch)).toBeNull()
    expect(h.notices).toHaveLength(told)
    // A read after dispose refuses before any walk starts.
    const walked = h.walks.length
    await expect(h.index.base(h.bot)).rejects.toThrow('disposed')
    expect(h.walks).toHaveLength(walked)

    // A reader closed (at quit) under a walk in flight: the read rejects, and nothing goes unhandled.
    const fresh = harness()
    fresh.hold()
    const closing = fresh.index.base(fresh.bot)
    fresh.index.readEveryBot()
    await fresh.walkArrived(1)
    const rejected = expect(closing).rejects.toThrow()
    fresh.index.dispose()
    await fresh.client.close()
    await rejected
    fresh.release()
    await turn()
  })
})
