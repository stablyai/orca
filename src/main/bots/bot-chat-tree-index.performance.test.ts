import { countIo, expectIoAtScale } from '../../shared/testing/operation-count.test-support'
import { recordedAutomationChatNames } from './bot-chat-automation-origin'
import { OWNER_ACTS_FOR } from '../../shared/bots/bot-acts-for'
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
import { settleFailedWorkerTurn } from '../runtime/orchestration/workers/turn-stops/worker-turn-failure-settlement'
import { BotDispatchPlacement } from './bot-chat-dispatches'
import { withBackgroundRun, withoutBackgroundRun } from './bot-background-run-history'
import { createBotChatTreeIndex } from './bot-chat-tree-index'
import { BotChatTreeWorkerCache } from './bot-chat-tree-worker-cache'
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

it.each([10, 100, 1_000])(
  'settles with constant invalidation after %i historical failures',
  async (count) => {
    const db = new OrchestrationDb(':memory:')
    const session = testOrcaSessionId('11111111-1111-4111-8111-111111111111')
    const bots = Array.from({ length: 10 }, (_, i) => makeTestBot({ id: `bot-${i}` }))
    const links = [
      {
        source: 'slack' as const,
        externalId: 't',
        sessionId: session,
        agent: 'codex' as const,
        paneKey: chatPaneKey(session),
        createdAt: 0
      }
    ]
    const index = createBotChatTreeIndex({
      bots: () => bots,
      records: () => null,
      db: () => db,
      backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
      inputs: (bot) => ({
        bot,
        workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
        links: bot === bots[0] ? links : [],
        automationById: new Map(),
        runs: []
      }),
      changed: () => {}
    })
    try {
      const run = db.createRun({ objective: 'r', coordinatorHandle: 'c', coordinatorPaneKey: null })
      const task = db.createTask({ runId: run.id, spec: 'diff' })
      db.db.exec(`
        WITH RECURSIVE h(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM h WHERE i < ${count})
        INSERT INTO dispatch_contexts(id, task_id, run_id, creator_orca_session_id, status, last_failure)
        SELECT 'prior_' || i, '${task.id}', '${run.id}', '${session}', 'failed', 'Prev' FROM h;
        INSERT INTO remote_dispatches(dispatch_id, conversation_id, run_id, environment_id, task_id, status, task_settled_here)
        SELECT 'remote_' || id, 'peer_run', run_id, 'peer', task_id, 'dispatched', 2 FROM dispatch_contexts WHERE task_id = '${task.id}';
      `)
      const dispatch = db.createDispatchContext({
        taskId: task.id,
        assigneeHandle: 'term_worker',
        creator: { kind: 'session', orcaSessionId: session },
        maxDepth: 10
      })
      const cache = new BotChatTreeWorkerCache()
      const base = {
        taskId: task.id,
        runId: run.id,
        state: 'failed' as const,
        liveness: 'exited' as const,
        title: 'diff',
        agent: null,
        host: 'local' as const,
        worktreeId: null,
        paneKey: null,
        chatSessionId: null,
        startedAt: 1,
        settledAt: 2
      }
      for (const [i, bot] of bots.entries()) {
        index.base(bot)
        const id = `prior_${i + 1}`
        const req = {
          botId: bot.id,
          source: db,
          dispatchIds: [id],
          settled: new Set([id]),
          evidenceOf: () => ''
        }
        await cache.read(req, async () => [{ ...base, dispatchId: id }])
      }
      const notices: (string | null)[] = []
      db.workerStatusListener = (id, change) => {
        notices.push(id)
        cache.rowChanged(id, change)
        index.dispatchLinkChanged(id, change)
      }
      let deletions = 0
      const del = Map.prototype.delete
      const spy = vi.spyOn(Map.prototype, 'delete').mockImplementation(function (
        this: Map<unknown, unknown>,
        k: unknown
      ) {
        if (k === dispatch.id || (typeof k === 'string' && k.startsWith('prior_'))) {
          deletions += 1
        }
        return del.call(this, k)
      })
      const apply = vi.spyOn(BotDispatchPlacement.prototype, 'apply')
      const reqErr = { kind: 'providerResponseFailed', text: 'Disconnected', facts: {} }
      const settled = settleFailedWorkerTurn(
        db,
        { kind: 'local', dispatch },
        { from: 'term_worker', turnKey: 'turn-1', requestError: reqErr },
        { notify: () => {} }
      )
      spy.mockRestore()
      await Promise.resolve()
      expect([settled, notices, deletions, apply.mock.calls.length]).toEqual([
        'settled',
        [dispatch.id],
        1,
        bots.length
      ])
      expect(apply.mock.calls.every(([, l]) => l.id === dispatch.id)).toBe(true)
      apply.mockRestore()
      expect(
        index
          .base(bots[0]!)
          .placement.dispatches()
          .find(({ id }) => id === dispatch.id)?.failed
      ).toBe(true)
    } finally {
      vi.restoreAllMocks()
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

// #77471, STA-32572: #76723 scanned retained chats for Activity and queried origins per changed record.
it.each(['added', 'dirty'])(
  'batches origins for %s chats and skips retained chats in Activity',
  async (action) => {
    const io = countIo()
    try {
      await expectIoAtScale(
        (size) => {
          const db = new OrchestrationDb(':memory:')
          const bot = makeTestBot({ id: 'batch' })
          const workspaceId = folderWorkspaceKey(bot.folderWorkspaceId)
          const inputs = { bot, workspaceId, links: [], automationById: new Map(), runs: [] }
          const records = new Map<string, AgentSessionConversationView>()
          const closed = new Set<string>()
          let listener: (ids: readonly string[], tabs: boolean) => void = () => {}
          let revision = 0
          const commit: typeof listener = (changed, tabs) => {
            revision += 1
            listener(changed, tabs)
          }
          const recordStamp = vi.fn((id: string) => records.get(id))
          const reader = {
            getRecord: (id: string) => records.get(id) ?? null,
            listRecords: () => [...records.values()],
            lineageRevision: () => records,
            isSessionTabRetired: (id: string) => closed.has(id),
            recordStamp,
            recordsRevision: () => revision,
            onRecordsChanged: (next: typeof listener) => {
              listener = next
              return () => {}
            }
          }
          const index = createBotChatTreeIndex({
            bots: () => [bot],
            records: () => reader,
            db: () => db,
            inputs: () => inputs,
            backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
            changed: () => {}
          })
          const base = index.base(bot)
          const ids = Array.from({ length: size }, (_, i) =>
            testOrcaSessionId(`batch-session-${i}`)
          )
          for (const sessionId of ids) {
            const record = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
            records.set(
              sessionId,
              agentSessionConversationView({
                ...record,
                conversationName: 'Original',
                location: { ...record.location, workspaceId }
              })
            )
            closed.add(sessionId)
            db.recordBotConversationActsFor(sessionId, {
              actsFor: [...OWNER_ACTS_FOR],
              automationId: 'deleted'
            })
          }

          closed.delete(ids[1]!)
          closed.delete(ids[2]!)
          if (action === 'dirty') {
            commit(ids, false)
            index.base(bot)
            closed.delete(ids[0]!)
            closed.add(ids[2]!)
            for (const [id, record] of records) {
              records.set(id, { ...record, conversationName: 'Renamed' })
            }
          }
          io.spy('sql', db, 'listBotConversationActsFor')
          return { db, index, base, bot, inputs, commit, ids, recordStamp }
        },
        ({ base, commit, ids, index, inputs, bot, recordStamp }) => {
          const visits = [
            vi.spyOn(base.chats, 'values'),
            vi.spyOn(base.chats, 'keys'),
            vi.spyOn(base.chats, 'entries'),
            vi.spyOn(base.chats, 'forEach'),
            vi.spyOn(base.chats, Symbol.iterator)
          ]
          commit(ids, action === 'dirty')
          expect([...recordedAutomationChatNames(index, inputs)].sort()).toEqual(
            action === 'dirty'
              ? [
                  [ids[0], 'Renamed'],
                  [ids[1], 'Renamed']
                ]
              : [
                  [ids[1], 'Original'],
                  [ids[2], 'Original']
                ]
          )
          recordStamp.mockClear()
          expect(index.base(bot)).toBe(base)
          expect(recordStamp).not.toHaveBeenCalled()
          for (const visit of visits) {
            expect(visit).not.toHaveBeenCalled()
          }
        },
        {
          n: 5,
          ceiling: { sql: 1, fs: 0, rpc: 0 },
          io,
          cleanup: ({ index, db }) => {
            index.dispose()
            db.close()
          }
        }
      )
    } finally {
      io.restore()
    }
  }
)
