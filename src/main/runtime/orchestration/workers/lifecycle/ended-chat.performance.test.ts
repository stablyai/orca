// Guards PR #72422: settling the chats a workspace removal closes runs inside the chat store's queue and
// again once it commits, so its database work must not grow with the chats, bots, other Runs or /clear
// chain; only with the Runs it unbinds. Its record reads grow by one per chat.
import { afterEach, expect, it, vi } from 'vitest'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import { countIo } from '../../../../../shared/testing/operation-count.test-support'
import { agentSessionRecordFixture } from '../../../../native-chat/testing/agent-session-record-test-fixture'
import { NodeSqliteStatement } from '../../../../sqlite/node-sqlite-statement'
import { retireStructuredSessionTabsForWorktree } from '../../../workspaces/removal/structured-session-worktree-teardown'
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
  // other chats and `size` more bots live elsewhere. One batch holds them all.
  const chain = Array.from({ length: size + 1 }, (_, n) => chat(1, n))
  const idle = Array.from({ length: size }, (_, n) => chat(2, n))
  const botChats = Array.from({ length: size }, (_, n) => chat(4, n))
  const live = chain[size]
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
    ...botChats.map((sessionId) => agentSessionRecordFixture({ sessionId, location: home }))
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
    sessionTabs: [live, ...idle, ...botChats].map((sessionId) => ({
      tabId: `tab-${sessionId}`,
      sessionId
    })),
    bots: () => (counts.botLists++, bots)
  })
  const runs = Array.from({ length: size }, () => createRun(rig.db, chain[0]).id)
  const botRuns = botChats.map((sessionId) => createRun(rig.db, sessionId).id)
  idle.forEach((_, n) => createRun(rig.db, chat(3, n)))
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
      [...chain, ...idle, ...botChats].map((sessionId) => ({ sessionId, agent: 'claude' as const }))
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
    expect(botRuns.map((run) => rig.db.getRun(run)?.coordinator_orca_session_id)).toEqual(botChats)
    return counts
  } finally {
    await rig.close()
  }
}

it('closing a workspace costs one work lookup and one bot read per pass, and SQL only per Run it unbinds', async () => {
  // Both passes: 5 statements, then 7 per Run unbound (2 of them Run reads); bots read once per pass
  // and judged once per workspace; records read 4 + 5 per `size`.
  expect({ n: await closeWorkspace(2), tenN: await closeWorkspace(20) }).toEqual({
    n: { sql: 19, runReads: 7, records: 14, botLists: 2, ownership: 3 },
    tenN: { sql: 145, runReads: 43, records: 104, botLists: 2, ownership: 3 }
  })
})
