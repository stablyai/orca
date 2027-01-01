import { expect, it, vi } from 'vitest'
import {
  agentSessionConversationView,
  type AgentSessionConversationView
} from '#shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '#shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { testOrcaSessionId } from '#shared/agent-session/identity/orca-session-address-test-fixture'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '#shared/agent-session/identity/orca-session-address'
import type { Automation } from '#shared/automations/automation-definition'
import type { AutomationRun } from '#shared/automations/history/automation-run'
import type { Bot } from '#shared/bot-types'
import type { ExternalConversationLink } from '#shared/connectors/external-conversation-link'
import { folderWorkspaceKey } from '#shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { structuredWorkerProcessIncarnation } from '../../runtime/orchestration/terminal-authority/structured-sessions/structured-worker-incarnation'
import { readBotOwnWork } from '../chats/bot-own-chat-panes'
import { BotDispatchPlacement } from '../work/bot-chat-dispatches'
import { buildBotChatBase, readBotChatInputs } from './bot-chat-tree-base'
import type { BotChatTreeHost } from './bot-chat-tree-host'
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
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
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

type Seed = {
  db: OrchestrationDb
  bots: Bot[]
  records: ReadonlyMap<string, AgentSessionConversationView>
  closed?: ReadonlySet<string>
  automations?: Automation[]
  runs?: AutomationRun[]
  links?: ExternalConversationLink[]
}

const chatId = (digit: string) =>
  testOrcaSessionId(`${digit.repeat(8)}-bbbb-4bbb-8bbb-bbbbbbbbbbbb`)

function automationIn(workspaceId: string, fields: Partial<Automation>): Automation {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a base reads only these fields.
  return { workspaceId, ...fields } as unknown as Automation
}

function chatRun(id: string, automationId: string, chatSessionId: string, pane?: string) {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a base reads only these fields.
  return { id, automationId, chatSessionId, terminalPaneKey: pane } as unknown as AutomationRun
}

/** A host and its index over `seed`, which a test changes in place. */
function hostOver(seed: Seed) {
  const lineage = {}
  const reader = {
    getRecord: vi.fn((id: string) => seed.records.get(id) ?? null),
    listRecords: () => [...seed.records.values()],
    lineageRevision: () => lineage,
    latestClearedFrom: () => null,
    isSessionTabRetired: (id: string) => seed.closed?.has(id) ?? false,
    onRecordsChanged: () => () => {}
  }
  const backgroundRuns = { botOfLook: () => null, botOfTidyUp: () => null }
  const index = createBotChatTreeIndex({
    bots: () => seed.bots,
    records: () => reader,
    db: () => seed.db,
    backgroundRuns,
    inputs: (bot) => readBotChatInputs(host, bot),
    changed: () => {}
  })
  const host: BotChatTreeHost = {
    bots: () => seed.bots,
    externalConversations: () => seed.links ?? [],
    chatTabs: async () => [],
    statusRows: () => [],
    automations: () => seed.automations ?? [],
    automationRuns: () => Map.groupBy(seed.runs ?? [], (run) => run.automationId),
    recordedWorkers: async () => [],
    sessionRecords: async () => reader,
    db: () => seed.db,
    dispatchWorkers: async () => [],
    backgroundRuns,
    index
  }
  const sources = {
    parts: {
      orchestration: {
        getOrchestrationDb: () => seed.db,
        getExistingOrchestrationDb: () => seed.db
      },
      commands: {
        automations: {
          listRuns: () => [],
          show: () => {
            throw new Error('Automation not found.')
          }
        }
      },
      catalog: { readAgentWorkerWorkspaces: async () => new Map() }
    }
  }
  return { reader, index, host, sources }
}

// Perf contract (#82877 — every bots.chats.own read walked all 41.8k saved chats): a warm read asks only
// about open chats, in one party query, and still classes the work under a teammate's closed chat.
it('reads own work from open chats and live Dispatches, not the closed history', async () => {
  const db = new OrchestrationDb(':memory:')
  const [openA, closedA, timHome, timChat, openB] = [...'12345'].map(chatId)
  const tim = { kind: 'account', accountId: 'tim', email: 'tim@example.test', addedAt: 1 } as const
  const bots = [
    makeTestBot({
      id: 'a',
      folderWorkspaceId: 'home-a',
      shares: [{ ...tim, shareId: 'share-tim', homeSessionId: timHome }]
    }),
    makeTestBot({ id: 'b', folderWorkspaceId: 'home-b' })
  ]
  const homeA = folderWorkspaceKey('home-a')
  const records = new Map<string, AgentSessionConversationView>([
    ...[openA, closedA, timHome, timChat].map((id) => [id, recordIn(homeA, id)] as const),
    [openB, recordIn(folderWorkspaceKey('home-b'), openB)]
  ])
  db.botConversationActsFor.recordBotConversationActsFor(timChat, {
    actsFor: [{ kind: 'person', source: 'orca', userId: 'tim', workspaceId: null, role: 'member' }]
  })
  // A paired server's own Dispatch has no row here, so only its chat says whose it is.
  db.db
    .prepare(
      `INSERT INTO remote_dispatches
         (dispatch_id, conversation_id, run_id, task_id, environment_id, status, creator_orca_session_id)
       VALUES ('ctx_remote', 'link', 'run', 'task', 'env_box', 'dispatched', ?)`
    )
    .run(timHome)
  const { reader, index, host, sources } = hostOver({
    db,
    bots,
    records,
    closed: new Set([closedA, timHome, timChat]),
    automations: [
      automationIn(homeA, {
        id: 'auto-tim',
        name: 'Digest',
        bot: { botId: 'a', runsIn: 'chat', chat: { sessionId: timChat }, resultsTo: 'chat' }
      })
    ]
  })
  try {
    const context = { db, backgroundRuns: host.backgroundRuns }
    buildBotChatBase(context, reader, readBotChatInputs(host, bots[0]), [...records.values()])
    expect(reader.getRecord).not.toHaveBeenCalled()

    const cold = await readBotOwnWork(host, undefined, { reader: 'owner', sources })
    const stamps = vi.spyOn(db.botConversationActsFor, 'listBotConversationActsFor')
    const parties = vi.spyOn(db.sessionParties, 'readSessionPartyRows')
    const party = vi.spyOn(db.workerTerminals, 'getWorkerTerminalResourceByProcessIncarnation')
    reader.getRecord.mockClear()
    const warm = await readBotOwnWork(host, undefined, { reader: 'owner', sources })

    expect(warm).toEqual(cold)
    expect(warm.chats.a).toHaveLength(1)
    expect(warm.chats.b).toHaveLength(1)
    expect(warm.othersWork).toEqual({
      a: {
        chatIds: [],
        paneKeys: [],
        dispatchIds: ['ctx_remote'],
        workspaces: [],
        automationIds: ['auto-tim']
      }
    })
    expect(stamps.mock.calls.map(([ids]) => ids)).toEqual([[openA, timChat, openB]])
    expect(reader.getRecord.mock.calls.flat()).toEqual([openA, openB])
    expect(parties.mock.calls).toEqual([[[openA, openB]]])
    // A chat the batch found to be no worker is not asked about again on its own.
    expect(party).not.toHaveBeenCalled()
  } finally {
    index.dispose()
    db.close()
  }
})

// Perf contract (#82877 — each automation run rebuilt its bot's whole base): a chat run that starts, moves,
// is renamed or is retired renames its chats in place, and the base still matches a full build.
it('applies automation chat runs without re-walking the bot history', () => {
  const db = new OrchestrationDb(':memory:')
  const bot = makeTestBot({ id: 'a', folderWorkspaceId: 'home-a' })
  const home = folderWorkspaceKey('home-a')
  const [first, second, linked, elsewhere] = [...'1234'].map(chatId)
  const nightly = automationIn(home, { id: 'nightly', name: 'Nightly' })
  const withWait = (name: string) => ({
    automations: [nightly, automationIn(home, { id: 'wait', name, once: {} })]
  })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a base reads only these fields of a link.
  const link = { sessionId: linked, source: 'slack', place: '#ops' } as ExternalConversationLink
  const seed: Seed = {
    db,
    bots: [bot],
    records: new Map([first, second, linked].map((id) => [id, recordIn(home, id)] as const)),
    automations: [nightly],
    links: [link]
  }
  const { index } = hostOver(seed)
  const walk = vi.spyOn(BotDispatchPlacement.prototype, 'walk')
  /** Each chat's label after a write, and how many times reading it walked the history. */
  const after = (change: Partial<Seed>) => {
    Object.assign(seed, change)
    walk.mockClear()
    const { chats } = index.base(bot)
    const walks = walk.mock.calls.length
    expect(index.verify(bot.id).drift).toBe(false)
    return [walks, ...[first, second, linked].map((id) => chats.get(id)?.originLabel)]
  }
  try {
    expect(after({})).toEqual([1, undefined, undefined, '#ops'])
    const started = [chatRun('run-1', 'nightly', first), chatRun('run-2', 'nightly', linked)]
    expect(after({ runs: started })).toEqual([0, 'Nightly', undefined, '#ops'])
    const moved = [chatRun('run-1', 'nightly', second), started[1]]
    expect(after({ runs: moved })).toEqual([0, undefined, 'Nightly', '#ops'])
    expect(after(withWait('Wait'))).toEqual([0, undefined, 'Nightly', '#ops'])
    const waited = [...moved, chatRun('run-3', 'wait', first)]
    expect(after({ runs: waited })).toEqual([0, 'Wait', 'Nightly', '#ops'])
    expect(after(withWait('Later'))).toEqual([0, 'Later', 'Nightly', '#ops'])
    expect(after({ automations: [nightly], runs: [] })).toEqual([0, undefined, undefined, '#ops'])

    // A run's pane places Dispatches, and a chat outside the home is a creator: both need the walk.
    const paned = [chatRun('run-4', 'nightly', first, 'tab-1:1')]
    expect(after({ runs: paned })).toEqual([1, 'Nightly', undefined, '#ops'])
    seed.runs = [...paned, chatRun('run-5', 'nightly', elsewhere)]
    walk.mockImplementationOnce(() => {
      throw new Error('database is locked')
    })
    expect(() => index.base(bot)).toThrow('database is locked')
    expect(after({})).toEqual([1, 'Nightly', undefined, '#ops'])
  } finally {
    walk.mockRestore()
    index.dispose()
    db.close()
  }
})

// Perf contract (#82877 — a cold read parsed whom all 41.8k chats act for to find their automations).
it('names recorded automation chats without reading whom they act for', () => {
  const db = new OrchestrationDb(':memory:')
  const [manual, blank, automated] = [...'123'].map(chatId)
  try {
    const insert = db.db.prepare(
      'INSERT INTO bot_conversation_acts_for (session_id, acts_for, automation_id) VALUES (?, ?, ?)'
    )
    insert.run(manual, '[]', null)
    insert.run(blank, '[]', '')
    insert.run(automated, 'not json', 'nightly')
    const chats = [manual, blank, automated]
    const named = db.botConversationActsFor.listBotConversationAutomationIds(chats)
    expect(named).toEqual(new Map([[automated, 'nightly']]))
  } finally {
    db.close()
  }
})

// Perf contract (#82877 — a cold read held orcad's thread for 2-4 s while it built every bot).
it('gives other work a turn between cold bots, then reads bots and database afresh', async () => {
  const swapped = new OrchestrationDb(':memory:')
  const db = new OrchestrationDb(':memory:')
  const bots = ['a', 'b', 'c'].map((id) => makeTestBot({ id, folderWorkspaceId: `home-${id}` }))
  const records = new Map(
    bots.map(({ folderWorkspaceId }, at) => {
      const id = chatId(String(at + 1))
      return [id, recordIn(folderWorkspaceKey(folderWorkspaceId), id)] as const
    })
  )
  const seed: Seed = { db: swapped, bots, records }
  const { index, host, sources } = hostOver(seed)
  const readBase = index.base.bind(index)
  let now = 0
  const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
  const base = vi.spyOn(index, 'base').mockImplementation((...args) => {
    now += 20
    return readBase(...args)
  })
  try {
    const renamed = { ...bots[2], name: 'Renamed' }
    const builtBefore: number[] = []
    setImmediate(() => {
      builtBefore.push(base.mock.calls.length)
      seed.bots = [bots[0], renamed]
      seed.db = db
      swapped.close()
    })
    const work = await readBotOwnWork(host, undefined, { reader: 'owner', sources })
    expect(builtBefore).toEqual([1])
    expect(base.mock.calls.map(([bot]) => bot)).toEqual([bots[0], renamed])
    expect(Object.keys(work.chats)).toEqual(['a', 'c'])

    base.mockClear()
    const caller = new AbortController()
    const { signal } = caller
    setImmediate(() => caller.abort(new Error('client left')))
    const left = readBotOwnWork(host, undefined, { reader: 'owner', sources, signal })
    await expect(left).rejects.toThrow('client left')
    expect(base).toHaveBeenCalledTimes(1)
  } finally {
    clock.mockRestore()
    index.dispose()
    db.close()
  }
})
