// Guards PR #72422: settling the chats a workspace removal closes runs inside the chat store's queue and
// again once it commits, so its database work must not grow with the bots, other Runs, /clear chain or
// Dispatch history; only with the chats it hides and the Runs it unbinds. Its record reads grow by one per chat.
// Guards PR #76199: the deleted-workspace sweep settles its chats once, after their commits: one database
// lookup and one bot read per sweep, no titled record read, and SQL only per Run it unbinds.
import { afterEach, expect, it, vi } from 'vitest'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { countIo } from '../../../../../shared/testing/operation-count.test-support'
import { agentSessionRecordFixture } from '../../../../native-chat/testing/agent-session-record-test-fixture'
import { NodeSqliteStatement } from '../../../../sqlite/node-sqlite-statement'
import { retireStructuredSessionTabsForWorktree } from '../../../workspaces/removal/structured-session-worktree-teardown'
import { forgetHostNativeChats } from '../../../../workspaces/cleanup/chat-history/deleted-workspace-native-chats'
import type { OrchestrationDb } from '../../db/orchestration-db'
import { createRun, openHideRig } from './ended-chat-hide.test-fixture'

afterEach(() => vi.restoreAllMocks())

const location = { workspaceId: 'repo::/a' }
const chat = (kind: number, n: number) =>
  testOrcaSessionId(
    `7b0c4c55-1f7e-4c55-9d43-${kind.toString(16)}${n.toString(16).padStart(11, '0')}`
  )
const STATEMENT = NodeSqliteStatement.prototype
const EXECUTE = { all: STATEMENT.all, get: STATEMENT.get, run: STATEMENT.run }
const RUN_READ = /\bFROM (runs|peer_runs)\b/

async function closeWorkspace(size: number) {
  // The live chat ends a /clear chain of `size` steps and coordinates `size` Runs; `size` idle chats
  // hold nothing; `size` bot chats in one bot's home each coordinate a Run; `size` Runs belong to
  // other chats and `size` more bots live elsewhere. Every chat has `size` completed Dispatches, and one
  // more chat works an open Dispatch that names it only by address. One batch holds them all.
  const chain = Array.from({ length: size + 1 }, (_, n) => chat(1, n))
  const idle = Array.from({ length: size }, (_, n) => chat(2, n))
  const botChats = Array.from({ length: size }, (_, n) => chat(4, n))
  const live = chain[size]
  const addressed = chat(6, 0)
  const home = { workspaceId: folderWorkspaceKey('home') }
  const records = [
    ...chain.map((sessionId, n) =>
      agentSessionRecordFixture({
        sessionId,
        location,
        ...(n < size
          ? {
              conversationCommand: {
                command: 'clear',
                phase: 'committed',
                state: 'completed',
                replacementSessionId: chain[n + 1],
                operationId: `clear-${n}`,
                callerKey: 'test'
              }
            }
          : {})
      })
    ),
    ...idle.map((sessionId) => agentSessionRecordFixture({ sessionId, location })),
    ...botChats.map((sessionId) => agentSessionRecordFixture({ sessionId, location: home })),
    agentSessionRecordFixture({ sessionId: addressed, location })
  ]
  const counts = { sql: 0, runReads: 0, records: 0, botLists: 0, ownership: 0 }
  const bots = [
    ...Array.from({ length: size }, (_, n) => ({ folderWorkspaceId: `bot-${n}` })),
    { folderWorkspaceId: 'home' }
  ]
  const find = bots.find.bind(bots)
  bots.find = (...args: Parameters<typeof find>) => (counts.ownership++, find(...args))
  const rig = await openHideRig({
    records,
    sessionTabs: [live, ...idle, ...botChats, addressed].map((sessionId) => ({
      tabId: `tab-${sessionId}`,
      sessionId
    })),
    bots: () => (counts.botLists++, bots)
  })
  const runs = Array.from({ length: size }, () => createRun(rig.db, chain[0]).id)
  const botRuns = botChats.map((sessionId) => createRun(rig.db, sessionId).id)
  idle.forEach((_, n) => createRun(rig.db, chat(3, n)))
  const history = createRun(rig.db, chat(5, 0)).id
  const assign = (sessionId: OrcaSessionId) =>
    rig.db.createDispatchContext({
      taskId: rig.db.createTask({ runId: history, spec: 'work' }).id,
      assigneeHandle: formatOrcaSessionAddress(sessionId),
      creator: { kind: 'system' },
      maxDepth: 5
    }).id
  const complete = rig.db.db.prepare(
    "UPDATE dispatch_contexts SET status = 'completed' WHERE id = ?"
  )
  for (const sessionId of [live, ...idle, ...botChats, addressed]) {
    Array.from({ length: size }, () => complete.run(assign(sessionId)))
  }
  const open = assign(addressed)
  rig.db.db
    .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = NULL WHERE id = ?')
    .run(open)
  const read = rig.store.getConversation
  vi.spyOn(rig.store, 'getConversation').mockImplementation((id) => (counts.records++, read(id)))
  for (const method of ['all', 'get', 'run'] as const) {
    vi.spyOn(STATEMENT, method).mockImplementation(function (this: NodeSqliteStatement, ...args) {
      counts.sql++
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: every statement keeps the SQL it was prepared from.
      if (method !== 'run' && RUN_READ.test((this as unknown as { sql: string }).sql)) {
        counts.runReads++
      }
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwards the call to the method it replaces.
      return (EXECUTE[method] as (...a: unknown[]) => never).apply(this, args)
    })
  }
  const io = countIo()
  try {
    const before = io.read()
    await retireStructuredSessionTabsForWorktree(
      [...chain, ...idle, ...botChats, addressed].map((sessionId) => ({
        sessionId,
        agent: 'claude' as const
      }))
    )
    expect(io.delta(before)).toMatchObject({ fs: 0, rpc: 0 })
  } finally {
    io.restore()
    vi.restoreAllMocks()
  }
  try {
    expect(runs.map((run) => rig.db.getRun(run)?.coordinator_orca_session_id ?? null)).toEqual(
      runs.map(() => null)
    )
    expect(rig.db.getDispatchContextById(open)?.status).toBe('failed')
    expect(botRuns.map((run) => rig.db.getRun(run)?.coordinator_orca_session_id)).toEqual(botChats)
    return counts
  } finally {
    await rig.close()
  }
}

it('closing a workspace costs one Run lookup and one bot read per pass, two Dispatch probes per chat, and SQL per Run it unbinds', async () => {
  // Both passes: 50 statements, then 15 per `size`: 2 probes per chat per pass for its `2 * size` chats
  // and 7 per Run unbound (2 of them Run reads); bots read once per pass and judged once per folder workspace;
  // records read 6 + 5 per `size`.
  expect({ n: await closeWorkspace(2), tenN: await closeWorkspace(20) }).toEqual({
    n: { sql: 80, runReads: 9, records: 16, botLists: 2, ownership: 2 },
    tenN: { sql: 350, runReads: 45, records: 106, botLists: 2, ownership: 2 }
  })
})

async function sweepWorkspace(size: number, withDb: boolean) {
  // `size` chats in a gone git worktree each coordinate a Run, and `size` in one bot's home each
  // coordinate one it keeps; `size` more bots live elsewhere and one teammate's Home is shared.
  const plain = Array.from({ length: size }, (_, n) => chat(7, n))
  const botChats = Array.from({ length: size }, (_, n) => chat(8, n))
  const home = { workspaceId: folderWorkspaceKey('home') }
  const counts = { sql: 0, lookups: 0, botLists: 0, ownership: 0, titledReads: 0 }
  const bots = [
    ...Array.from({ length: size }, (_, n) => ({ folderWorkspaceId: `bot-${n}` })),
    { folderWorkspaceId: 'home' }
  ]
  const find = bots.find.bind(bots)
  bots.find = (...args: Parameters<typeof find>) => (counts.ownership++, find(...args))
  const teammate = {
    chatSessionId: chat(9, 0),
    shares: [
      {
        kind: 'account' as const,
        shareId: 'share',
        accountId: 'teammate',
        name: 'Teammate',
        email: 'teammate@example.com',
        addedAt: 1,
        acceptedAt: 2,
        homeSessionId: plain[0]
      }
    ]
  }
  const rig = await openHideRig({
    records: [
      ...plain.map((sessionId) => agentSessionRecordFixture({ sessionId, location })),
      ...botChats.map((sessionId) => agentSessionRecordFixture({ sessionId, location: home }))
    ],
    sessionTabs: [],
    bots: () => (counts.botLists++, bots),
    teammateHomeBots: () => (counts.titledReads++, [teammate])
  })
  const runs = plain.map((sessionId) => createRun(rig.db, sessionId).id)
  const botRuns = botChats.map((sessionId) => createRun(rig.db, sessionId).id)
  rig.openDb = (): OrchestrationDb | null => (counts.lookups++, withDb ? rig.db : null)
  const chats = [...plain, ...botChats].map((sessionId) => rig.store.getRecord(sessionId)!)
  counts.titledReads = 0
  for (const method of ['all', 'get', 'run'] as const) {
    vi.spyOn(STATEMENT, method).mockImplementation(function (this: NodeSqliteStatement, ...args) {
      counts.sql++
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: forwards the call to the method it replaces.
      return (EXECUTE[method] as (...a: unknown[]) => never).apply(this, args)
    })
  }
  try {
    expect(await forgetHostNativeChats(chats, async () => true)).toMatchObject({
      deleted: 2 * size
    })
  } finally {
    vi.restoreAllMocks()
  }
  try {
    expect(runs.map((run) => rig.db.getRun(run)?.coordinator_orca_session_id ?? null)).toEqual(
      withDb ? runs.map(() => null) : plain
    )
    expect(botRuns.map((run) => rig.db.getRun(run)?.coordinator_orca_session_id)).toEqual(botChats)
    return counts
  } finally {
    await rig.close()
  }
}

it('a workspace sweep looks the database and bots up once, reads no titled record, and SQL grows only per Run it unbinds', async () => {
  // Without a database: one lookup and nothing else. With one: 1 coordinator query, then 7 per Run unbound.
  expect({
    absent: { n: await sweepWorkspace(2, false), tenN: await sweepWorkspace(20, false) },
    present: { n: await sweepWorkspace(2, true), tenN: await sweepWorkspace(20, true) }
  }).toEqual({
    absent: {
      n: { sql: 0, lookups: 1, botLists: 0, ownership: 0, titledReads: 0 },
      tenN: { sql: 0, lookups: 1, botLists: 0, ownership: 0, titledReads: 0 }
    },
    present: {
      n: { sql: 15, lookups: 1, botLists: 1, ownership: 1, titledReads: 0 },
      tenN: { sql: 141, lookups: 1, botLists: 1, ownership: 1, titledReads: 0 }
    }
  })
})
