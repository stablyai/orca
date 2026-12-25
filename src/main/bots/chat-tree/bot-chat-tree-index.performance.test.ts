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
import { formatOrcaSessionAddress } from '../../../shared/agent-session/identity/orca-session-address'
import { folderWorkspaceKey } from '../../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../../runtime/orchestration/db/orchestration-db'
import { BotDispatchPlacement } from '../work/bot-chat-dispatches'
import { createBotChatTreeIndex } from './bot-chat-tree-index'
import { makeTestBot } from '../bot.test-fixture'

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
