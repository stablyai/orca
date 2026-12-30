import { expect, it, vi } from 'vitest'
import {
  agentSessionConversationView,
  type AgentSessionConversationView
} from '../../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { testOrcaSessionId } from '../../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { structuredWorkerProcessIncarnation } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import { BotDispatchPlacement } from '../work/bot-chat-dispatches'
import { createBotChatTreeIndex } from './bot-chat-tree-index'
import { makeTestBot } from '../core/bot.test-fixture'

const recordIn = (workspaceId: string, sessionId: OrcaSessionId) => {
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
  return agentSessionConversationView({ ...base, location: { ...base.location, workspaceId } })
}

// Perf contract (follow-up to #54727 — main-process bot chat-tree full walk stalls on new chats):
// newly created home sessions join incrementally with 0 full walks, falling back on /clear or worker collisions.
it('adds new home sessions incrementally without re-walking historical Dispatches', async () => {
  const db = new OrchestrationDb(':memory:')
  const existingSession = testOrcaSessionId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa')
  const newSession = testOrcaSessionId('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb')
  const workerSession = testOrcaSessionId('cccccccc-cccc-4ccc-8ccc-cccccccccccc')
  const clearedSession = testOrcaSessionId('dddddddd-dddd-4ddd-8ddd-dddddddddddd')
  const collidingSession = testOrcaSessionId('eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee')
  const bot = makeTestBot({ id: 'bot-inc' })
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const makeRecord = (sessionId: OrcaSessionId) => recordIn(home, sessionId)
  const records = new Map<string, AgentSessionConversationView>([
    [existingSession, makeRecord(existingSession)]
  ])
  let lineageToken = {}
  let committed: (ids: readonly string[], tabsChanged: boolean) => void = () => {}
  const reader = {
    getRecord: (id: string) => records.get(id) ?? null,
    listRecords: () => [...records.values()],
    conversationCount: () => records.size,
    lineageRevision: () => lineageToken,
    latestClearedFrom: (id: string) => (id === clearedSession ? existingSession : null),
    onRecordsChanged: (listener: (ids: readonly string[], tabsChanged: boolean) => void) => {
      committed = listener
      return () => {}
    }
  }
  const changed = vi.fn()
  const index = createBotChatTreeIndex({
    bots: () => [bot],
    records: () => reader,
    db: () => db,
    backgroundRuns: { botOfLook: () => null, botOfReplyOnly: () => null },
    inputs: () => ({ bot, workspaceId: home, links: [], automationById: new Map(), runs: [] }),
    changed
  })
  const walkSpy = vi.spyOn(BotDispatchPlacement.prototype, 'walk')
  try {
    index.base(bot)
    expect(walkSpy).toHaveBeenCalledTimes(1)
    walkSpy.mockClear()

    // A brand-new home session joins and starts a worker before base() is even read again.
    db.workerStatusListener = (id, change) => index.dispatchLinkChanged(id, change)
    records.set(newSession, makeRecord(newSession))
    committed([newSession], false)

    const dispatch = db.dispatches.createDispatchContext({
      taskId: db.tasks.createTask({ runId: 'run_legacy_local', spec: 'New chat work' }).id,
      creator: { kind: 'session', orcaSessionId: newSession },
      assigneeHandle: formatOrcaSessionAddress(workerSession),
      maxDepth: 10
    })
    await Promise.resolve()

    expect(changed).toHaveBeenCalledWith({ botIds: [bot.id], kinds: ['workers'] })
    const updated = index.base(bot)
    expect(walkSpy).toHaveBeenCalledTimes(0)
    expect(updated.chats.has(newSession)).toBe(true)
    expect(updated.placement.has(dispatch.id)).toBe(true)
    expect([...index.knownDispatchOwners(dispatch.id)!]).toEqual([bot.id])
    expect(index.verify(bot.id).drift).toBe(false)

    // A /clear lineage change must still fall back to a full rebuild so root credit stays exact.
    walkSpy.mockClear()
    lineageToken = {}
    records.set(clearedSession, makeRecord(clearedSession))
    committed([clearedSession], false)
    index.base(bot)
    expect(walkSpy).toHaveBeenCalledTimes(1)
    expect(index.verify(bot.id).drift).toBe(false)

    // A new chat whose pre-existing dispatch targets an already-known worker must fall back to full walk.
    db.db.prepare("UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?").run(dispatch.id)
    walkSpy.mockClear()
    db.dispatches.createDispatchContext({
      taskId: db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Colliding worker' }).id,
      creator: { kind: 'session', orcaSessionId: collidingSession },
      assigneeHandle: formatOrcaSessionAddress(workerSession),
      maxDepth: 10
    })
    records.set(collidingSession, makeRecord(collidingSession))
    committed([collidingSession], false)
    index.base(bot)
    expect(walkSpy).toHaveBeenCalledTimes(1)
    expect(index.verify(bot.id).drift).toBe(false)
    await Promise.resolve()
  } finally {
    walkSpy.mockRestore()
    index.dispose()
    db.close()
  }
})

// Perf contract (#82877 — one retired Run rebuilt every bot's base): a deleted Dispatch rebuilds only
// the bots it was part of, and those bases still match a full build.
it('rebuilds only the bots a deleted Dispatch was part of', async () => {
  const db = new OrchestrationDb(':memory:')
  const session = (digit: string) =>
    testOrcaSessionId(`${digit.repeat(8)}-aaaa-4aaa-8aaa-aaaaaaaaaaaa`)
  const bots = ['a', 'b', 'c'].map((id) => makeTestBot({ id, folderWorkspaceId: `home-${id}` }))
  const [homeA, homeB, homeC] = bots.map((bot) => folderWorkspaceKey(bot.folderWorkspaceId))
  const [chatA, chatB, chatC, outside, sharedWorker, workerInC] = [...'123456'].map(session)
  const records = new Map<string, AgentSessionConversationView>([
    [chatA!, recordIn(homeA!, chatA!)],
    [chatB!, recordIn(homeB!, chatB!)],
    [chatC!, recordIn(homeC!, chatC!)],
    [workerInC!, recordIn(homeC!, workerInC!)]
  ])
  const lineageToken = {}
  const reader = {
    getRecord: (id: string) => records.get(id) ?? null,
    listRecords: () => [...records.values()],
    conversationCount: () => records.size,
    lineageRevision: () => lineageToken,
    latestClearedFrom: () => null,
    onRecordsChanged: () => () => {}
  }
  const start = (creator: OrcaSessionId, worker: OrcaSessionId): string => {
    const { id } = db.dispatches.createDispatchContext({
      taskId: db.tasks.createTask({ runId: 'run_legacy_local', spec: 'Work' }).id,
      creator: { kind: 'session', orcaSessionId: creator },
      assigneeHandle: formatOrcaSessionAddress(worker),
      maxDepth: 10
    })
    db.db
      .prepare(
        "UPDATE dispatch_contexts SET status = 'completed', process_incarnation = ? WHERE id = ?"
      )
      .run(structuredWorkerProcessIncarnation(worker), id)
    return id
  }
  const firstUse = start(chatA!, sharedWorker!)
  const reuse = start(chatB!, sharedWorker!)
  const nested = start(sharedWorker!, session('7'))
  const onlyB = start(chatB!, session('8'))
  const outsideToC = start(outside!, workerInC!)
  const noBots = start(outside!, session('9'))

  const changed = vi.fn()
  const index = createBotChatTreeIndex({
    bots: () => bots,
    records: () => reader,
    db: () => db,
    backgroundRuns: { botOfLook: () => null, botOfReplyOnly: () => null },
    inputs: (bot) => ({
      bot,
      workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
      links: [],
      automationById: new Map(),
      runs: []
    }),
    changed
  })
  db.workerStatusListener = (...change) => index.dispatchLinkChanged(...change)
  const walkSpy = vi.spyOn(BotDispatchPlacement.prototype, 'walk')
  /** The bots whose next read rebuilds, and the notices sent, after a write. */
  const after = async (write: () => void) => {
    changed.mockClear()
    write()
    await Promise.resolve()
    const rebuilt = bots.flatMap((bot) => {
      walkSpy.mockClear()
      index.base(bot)
      return walkSpy.mock.calls.length > 0 ? [bot.id] : []
    })
    expect(bots.map((bot) => index.verify(bot.id).drift)).toEqual([false, false, false])
    return { rebuilt, notices: changed.mock.calls.map(([scope]) => scope) }
  }
  const remove = (id: string) =>
    after(() => db.db.prepare('DELETE FROM dispatch_contexts WHERE id = ?').run(id))
  try {
    bots.forEach((bot) => index.base(bot))
    expect(index.base(bots[1]!).placement.has(nested)).toBe(false)
    expect(index.base(bots[2]!).chats.get(workerInC!)?.worker).toBe(true)

    expect(await remove(noBots)).toEqual({ rebuilt: [], notices: [] })
    expect(await remove(onlyB)).toEqual({
      rebuilt: ['b'],
      notices: [{ botIds: ['b'], kinds: ['workers'] }]
    })
    // B's reuse becomes the shared worker's first Dispatch, so what the worker started moves to B.
    expect(await remove(firstUse)).toEqual({
      rebuilt: ['a', 'b'],
      notices: [{ botIds: ['a', 'b'], kinds: ['workers'] }]
    })
    expect([...index.base(bots[1]!).placement.dispatchIds()]).toEqual([reuse, nested])
    // No bot started it, but its worker is a chat in C's home.
    expect(await remove(outsideToC)).toEqual({
      rebuilt: ['c'],
      notices: [{ botIds: ['c'], kinds: ['workers'] }]
    })
    expect(index.base(bots[2]!).chats.get(workerInC!)?.worker).toBeUndefined()

    expect(await after(() => db.resets.resetTasks())).toEqual({
      rebuilt: ['a', 'b', 'c'],
      notices: [{ kinds: ['workers'] }]
    })
  } finally {
    walkSpy.mockRestore()
    index.dispose()
    db.close()
  }
})
