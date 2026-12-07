import { expect, it, vi } from 'vitest'
import {
  agentSessionConversationView,
  type AgentSessionConversationView
} from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { formatOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { BotDispatchPlacement } from './bot-chat-dispatches'
import { withBackgroundRun, withoutBackgroundRun } from './bot-background-run-history'
import { createBotChatTreeIndex } from './bot-chat-tree-index'
import { BotLookAroundStore } from './bot-look-around-store'
import { makeTestBot } from './bot.test-fixture'

it.each([10, 100])(
  'finds a progress note owner without visiting any of %i bot placements',
  async (count) => {
    const db = new OrchestrationDb(':memory:')
    const ownerSession = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
    const workerSession = testOrcaSessionId('22222222-2222-4222-8222-222222222222')
    const bots = Array.from({ length: count }, (_, i) => makeTestBot({ id: `bot-${i}` }))
    const owner = bots.at(-1)!
    const listBots = vi.fn(() => bots)
    const reader = {
      getRecord: () => null,
      listRecords: () => [],
      onRecordsChanged: () => () => {}
    }
    const index = createBotChatTreeIndex({
      bots: listBots,
      records: () => reader,
      db: () => db,
      backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
      inputs: (bot) => ({
        bot,
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        links:
          bot === owner
            ? [
                {
                  source: 'slack',
                  externalId: 'test',
                  sessionId: ownerSession,
                  agent: 'codex',
                  paneKey: chatPaneKey(ownerSession),
                  createdAt: 0
                }
              ]
            : [],
        automationById: new Map(),
        runs: []
      }),
      changed: () => {}
    })
    const checks = vi.spyOn(BotDispatchPlacement.prototype, 'has')
    try {
      bots.forEach((bot) => index.base(bot))
      db.workerStatusListener = (id, change) => index.dispatchLinkChanged(id, change)
      const dispatch = db.createDispatchContext({
        taskId: db.createTask({ runId: 'run_legacy_local', spec: 'Work' }).id,
        creator: { kind: 'session', orcaSessionId: ownerSession },
        assigneeHandle: formatOrcaSessionAddress(workerSession),
        maxDepth: 10
      })
      // The production writer adds it to an already-built placement after the transaction.
      await Promise.resolve()
      listBots.mockClear()
      checks.mockClear()

      expect([...index.knownDispatchOwners(dispatch.id)!]).toEqual([owner.id])
      expect(index.knownDispatchOwners('missing')?.size).toBe(0)
      expect(checks).toHaveBeenCalledTimes(0)
      expect(listBots).toHaveBeenCalledTimes(0)

      bots.pop()
      index.base(bots[0]!)
      expect(index.knownDispatchOwners(dispatch.id)?.size).toBe(0)
      index.botCatalogChanged()
      expect(index.knownDispatchOwners(dispatch.id)).toBeUndefined()
    } finally {
      checks.mockRestore()
      index.dispose()
      db.close()
    }
  }
)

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
  const makeRecord = (sessionId: ReturnType<typeof testOrcaSessionId>) => {
    const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
    return agentSessionConversationView({
      ...base,
      location: { ...base.location, workspaceId: home }
    })
  }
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
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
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

    const dispatch = db.createDispatchContext({
      taskId: db.createTask({ runId: 'run_legacy_local', spec: 'New chat work' }).id,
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
    db.createDispatchContext({
      taskId: db.createTask({ runId: 'run_legacy_local', spec: 'Colliding worker' }).id,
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

// Perf contract (#57576, follow-up to #54727 — main-process bot chat-tree full walks): a look-around write
// rebuilds only the bot whose home record became or stopped being a run, and any other write no bot.
it('rebuilds only the bot whose home record became a look-around run', () => {
  const db = new OrchestrationDb(':memory:')
  const bots = ['bot-a', 'bot-b'].map((id) => makeTestBot({ id, folderWorkspaceId: `home-${id}` }))
  const sessions = [
    testOrcaSessionId('aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaab'),
    testOrcaSessionId('bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbc')
  ]
  const records = new Map<string, AgentSessionConversationView>(
    bots.map((bot, i) => {
      const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: sessions[i]! }))
      const location = { ...base.location, workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
      return [sessions[i]!, agentSessionConversationView({ ...base, location })] as const
    })
  )
  const reader = {
    getRecord: (id: string) => records.get(id) ?? null,
    listRecords: () => [...records.values()],
    onRecordsChanged: () => () => {}
  }
  const looks = new BotLookAroundStore({ read: () => null, write: async () => {} }, (runSessions) =>
    index.lookAroundChanged(runSessions)
  )
  const index = createBotChatTreeIndex({
    bots: () => bots,
    records: () => reader,
    db: () => db,
    backgroundRuns: looks,
    inputs: (bot) => ({
      bot,
      workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
      links: [],
      automationById: new Map(),
      runs: []
    }),
    changed: () => {}
  })
  const walkSpy = vi.spyOn(BotDispatchPlacement.prototype, 'walk')
  try {
    bots.forEach((bot) => expect(index.base(bot).chats.size).toBe(1))
    walkSpy.mockClear()

    // A write that marks or drops no run: here the owner saw Up next.
    looks.update('bot-a', (state) => ({ state: { ...state, seenAt: 1 }, result: null }))
    bots.forEach((bot) => index.base(bot))
    expect(walkSpy).toHaveBeenCalledTimes(0)

    looks.update('bot-a', (state) => ({
      state: withBackgroundRun(state, sessions[0]!, 2, 50),
      result: null
    }))
    expect(index.base(bots[1]!).chats.size).toBe(1)
    expect(walkSpy).toHaveBeenCalledTimes(0)
    expect(index.base(bots[0]!).chats.size).toBe(0)
    expect(walkSpy).toHaveBeenCalledTimes(1)

    // Taken back, the run's session stays a run, so its bot rebuilds nothing.
    looks.update('bot-a', (state) => ({
      state: withoutBackgroundRun(state, sessions[0]!),
      result: null
    }))
    expect(index.base(bots[0]!).chats.size).toBe(0)
    expect(walkSpy).toHaveBeenCalledTimes(1)
    bots.forEach((bot) => expect(index.verify(bot.id).drift).toBe(false))
  } finally {
    walkSpy.mockRestore()
    index.dispose()
    db.close()
  }
})
