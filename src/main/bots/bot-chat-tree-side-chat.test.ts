import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it } from 'vitest'
import {
  agentSessionConversationView,
  type AgentSessionConversationView
} from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import { formatOrcaSessionAddress } from '../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/attempt-outcome-projection'
import { makeTestBot } from './bot.test-fixture'
import { readBotChatTreeParts, type BotChatTreeHost } from './bot-chat-tree-host'

const HOME = testOrcaSessionId('home-chat')
const SIDE = testOrcaSessionId('side-chat')

let dir: string | undefined
let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
})

// Issue #63164: an open, user-named side chat, read and older than Home, is missing from the bot list.
async function listedChats(
  sideIsWorkerOfHome: boolean,
  kept: { tab: boolean; userNamed: boolean } = { tab: true, userNamed: true }
): Promise<string[]> {
  dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-side-'))
  const orchestration = new OrchestrationDb(join(dir, 'orchestration.db'))
  db = orchestration
  const bot = makeTestBot()
  const home = folderWorkspaceKey(bot.folderWorkspaceId)

  if (sideIsWorkerOfHome) {
    // Home dispatched a worker that ran in the session the user later opened and renamed as a side chat.
    const dispatch = orchestration.createDispatchContext({
      taskId: orchestration.createTask({ runId: 'run_legacy_local', spec: 'Audit' }).id,
      assigneeHandle: formatOrcaSessionAddress(SIDE),
      creator: { kind: 'session', orcaSessionId: HOME },
      maxDepth: Number.MAX_SAFE_INTEGER
    })
    orchestration.db
      .prepare(
        "INSERT INTO worker_dispatches (dispatch_id, state, worktree_id) VALUES (?, 'stopped', ?)"
      )
      .run(dispatch.id, home)
    orchestration.failDispatch(dispatch.id, 'stopped')
  }

  const makeRecord = (sessionId: typeof HOME, name: string, at: number, userNamed = false) => {
    const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
    return agentSessionConversationView({
      ...base,
      conversationName: name,
      ...(userNamed ? { conversationNameSource: 'user' as const } : {}),
      lastTurn: { prompt: 'Hi', reply: 'Hello', at, state: 'settled' },
      location: { ...base.location, workspaceId: home }
    })
  }
  const records = new Map<string, AgentSessionConversationView>(
    [makeRecord(HOME, 'Home Chat', 200), makeRecord(SIDE, 'My side chat', 100, kept.userNamed)].map(
      (r) => [r.sessionId, r]
    )
  )
  const host: BotChatTreeHost = {
    bots: () => [bot],
    externalConversations: () => [
      {
        source: 'slack',
        externalId: 'x',
        sessionId: HOME,
        agent: 'codex',
        paneKey: `chat:${HOME}`,
        createdAt: 0,
        seenAt: 0
      }
    ],
    // The side chat's tab is open.
    chatTabs: async () => (kept.tab ? [{ sessionId: SIDE, title: 'My side chat' }] : []),
    statusRows: () => [],
    automations: () => [],
    automationRuns: () => new Map(),
    recordedWorkers: async () => [],
    sessionRecords: async () => ({
      getRecord: (id) => records.get(id) ?? null,
      listRecords: () => [...records.values()]
    }),
    db: () => orchestration,
    dispatchWorkers: async () => [],
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null }
  }
  const parts = await readBotChatTreeParts(host, { botId: bot.id })
  return parts.tree.chats.map((chat) => chat.chatId)
}

it('lists an open side chat that no dispatch used (control)', async () => {
  expect(await listedChats(false)).toEqual(expect.arrayContaining([HOME, SIDE]))
})

it('lists an open, user-named side chat even when a Home dispatch ran in its session', async () => {
  expect(await listedChats(true)).toEqual(expect.arrayContaining([HOME, SIDE]))
})

it('keeps a tab-open or user-named chat a Home dispatch ran in', async () => {
  expect(await listedChats(true, { tab: true, userNamed: false })).toContain(SIDE)
  expect(await listedChats(true, { tab: false, userNamed: true })).toContain(SIDE)
})

it('still hides a worker-only chat: no tab, not named by the owner', async () => {
  expect(await listedChats(true, { tab: false, userNamed: false })).not.toContain(SIDE)
})
