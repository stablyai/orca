// The chat-tree index's rebuild walks a bot's Dispatch history on the orchestration reader thread: the
// real reader client, request queue and thread handler run here behind the same asynchronous boundary.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { Bot } from '../../shared/bot-types'
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { DISPATCH_LINKS_CREATED_BY_ANY_SQL } from '../runtime/orchestration/db/dispatch-context/dispatch-link-walk'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationReaderClient } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader as closeReaderConnection,
  handleOrchestrationRead
} from '../runtime/orchestration/db/reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../runtime/orchestration/db/reader-worker/orchestration-reader-protocol'
import { inProcessWorker } from '../worker-threads/in-process-worker.test-fixture'
import type { BotChatInputs } from './bot-chat-tree-base'
import { createBotChatTreeIndex } from './bot-chat-tree-index'
import { BotLookAroundStore } from './bot-look-around-store'
import { makeTestBot } from './bot.test-fixture'

const CHAT = testOrcaSessionId('chat-session')
const READ_TIMEOUT_MS = 50

const cleanups: (() => void)[] = []
afterEach(() => {
  closeReaderConnection()
  for (const cleanup of cleanups.splice(0).reverse()) {
    cleanup()
  }
})

function openDb(): { db: OrchestrationDb; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-tree-walk-'))
  const path = join(dir, 'orchestration.db')
  const db = new OrchestrationDb(path)
  cleanups.push(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { db, path }
}

let nextId = 0
/** A Dispatch the session created, written as any writer's, so the row's trigger tells the index. */
function insertDispatch(db: OrchestrationDb, creatorSession: string): string {
  nextId += 1
  const id = `ctx_walk${String(nextId).padStart(8, '0')}`
  db.db
    .prepare("INSERT INTO tasks (id, spec, task_title, status) VALUES (?, 'spec', ?, 'completed')")
    .run(`task_${id}`, id)
  db.db
    .prepare(
      "INSERT INTO dispatch_contexts (id, task_id, creator_orca_session_id, status) VALUES (?, ?, ?, 'completed')"
    )
    .run(id, `task_${id}`, creatorSession)
  return id
}

const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

function harness() {
  const first = openDb()
  let db = first.db
  const walks: OrchestrationReaderRequest[] = []
  // Each read runs on arrival, its snapshot then, as on the thread; a held answer waits for release().
  let holding = false
  const held: (() => void)[] = []
  const worker = inProcessWorker<OrchestrationReaderRequest>(async (request) => {
    walks.push(request)
    const response = handleOrchestrationRead(request)
    if (holding) {
      await new Promise<void>((resolve) => held.push(resolve))
    }
    return response
  })
  const client = new OrchestrationReaderClient(worker.factory, READ_TIMEOUT_MS)
  cleanups.push(() => client.dispose())
  const bot = makeTestBot({ id: 'bot-1', folderWorkspaceId: 'home-1' })
  const other = makeTestBot({ id: 'bot-2', folderWorkspaceId: 'home-2' })
  let bots: Bot[] = [bot]
  let now = 1_000_000
  const notices: BotChangeScope[] = []
  const listen = () => () => {}
  const records: AgentSessionRecordReader = {
    getRecord: () => null,
    listRecords: () => [],
    onRecordsChanged: listen
  }
  const inputs = (of: Bot): BotChatInputs => ({
    bot: of,
    workspaceId: folderWorkspaceKey(of.folderWorkspaceId),
    // The chat a connector conversation runs in: its session's Dispatches are the bot's.
    links:
      of.id === bot.id
        ? [{ source: 'slack', externalId: 'C1', sessionId: CHAT, agent: 'claude', paneKey: 'p' }]
        : [],
    automationById: new Map(),
    runs: []
  })
  const index = createBotChatTreeIndex({
    bots: () => bots,
    records: () => records,
    db: () => db,
    backgroundRuns: new BotLookAroundStore({ read: () => null, write: async () => {} }, () => {}),
    inputs,
    changed: (scope) => notices.push(scope),
    now: () => now,
    walkReader: () => client
  })
  cleanups.push(() => index.dispose())
  const follow = (target: OrchestrationDb) => {
    target.workerStatusListener = (id, change) => index.dispatchLinkChanged(id, change)
  }
  follow(db)
  // The walks of the bot's history; a notice's background read of the other bot walks its own.
  const walksOfBot = () =>
    walks.filter(
      (walk) => walk.read === 'dispatchLinkWalk' && walk.args.creators.orcaSessionIds.includes(CHAT)
    )
  return {
    index,
    client,
    walks,
    notices,
    bot,
    other,
    get db() {
      return db
    },
    swapDb(next: OrchestrationDb) {
      follow(next)
      db = next
    },
    setBots(next: Bot[]) {
      bots = next
    },
    advance(ms: number) {
      now += ms
    },
    hold() {
      holding = true
    },
    release() {
      holding = false
      held.splice(0).forEach((resolve) => resolve())
    },
    walksOfBot,
    walkArrived: (count: number) => vi.waitFor(() => expect(walksOfBot()).toHaveLength(count))
  }
}

function frontierQueries(prepare: { mock: { calls: unknown[][] } }): number {
  return prepare.mock.calls.filter(([sql]) => sql === DISPATCH_LINKS_CREATED_BY_ANY_SQL).length
}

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
    const h = harness()
    const dispatch = insertDispatch(h.db, CHAT)
    const last = await h.index.base(h.bot)
    h.index.lookAroundChanged()
    const prepare = vi.spyOn(h.db.db, 'prepare')
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const error = vi.spyOn(console, 'error').mockImplementation(() => {})
    // Answers never come back: each walk times out.
    h.hold()
    const noticesBefore = h.notices.length

    expect(await h.index.base(h.bot)).toBe(last)
    expect(h.walksOfBot()).toHaveLength(2)
    // Within the backoff: the last base stands and no walk is asked for, so no failure loop.
    expect(await h.index.base(h.bot)).toBe(last)
    expect(h.walksOfBot()).toHaveLength(2)
    expect(frontierQueries(prepare)).toBe(0)
    expect(h.notices).toHaveLength(noticesBefore)
    // A bot never read has no base to fall back on: its read fails, and a notice's read says so.
    const unread = makeTestBot({ id: 'bot-3', folderWorkspaceId: 'home-3' })
    h.setBots([h.bot, unread])
    await expect(h.index.base(unread)).rejects.toThrow()
    expect(h.index.readEveryBot()).toBe(false)
    expect(h.notices).toHaveLength(noticesBefore)

    // Past the backoff, the base is still marked to rebuild: the next read walks again (once the
    // timed-out thread has retired).
    h.release()
    await turn()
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
