import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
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
import { chatPaneKey } from '../../shared/agent-session/view/structured-agent-session-projection'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { ExternalConversationLink } from '../../shared/connectors/external-conversation-link'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/attempt-outcome-projection'
import { makeTestBot } from './bot.test-fixture'
import { readBotChatTree, type BotChatTreeHost } from './bot-chat-tree-host'
import { createBotChatTreeIndex } from './bot-chat-tree-index'

const CHAT = testOrcaSessionId('parent-chat')
const KEPT = testOrcaSessionId('kept-worker')
const DELETED = testOrcaSessionId('deleted-worker')

let dir: string | undefined
let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
  }
})

/** A settled Dispatch the chat started, whose worker ran in its own chat in `worktreeId`. */
function chatWorker(orchestration: OrchestrationDb, worker: typeof KEPT, worktreeId: string) {
  const dispatch = orchestration.createDispatchContext({
    taskId: orchestration.createTask({ runId: 'run_legacy_local', spec: worker }).id,
    assigneeHandle: formatOrcaSessionAddress(worker),
    creator: { kind: 'session', orcaSessionId: CHAT },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  orchestration.db
    .prepare(
      "INSERT INTO worker_dispatches (dispatch_id, state, worktree_id) VALUES (?, 'stopped', ?)"
    )
    .run(dispatch.id, worktreeId)
  orchestration.failDispatch(dispatch.id, 'stopped')
}

const parentChatLink: ExternalConversationLink = {
  source: 'slack',
  externalId: 'x',
  sessionId: CHAT,
  agent: 'codex',
  paneKey: chatPaneKey(CHAT),
  createdAt: 0
}

it("drops a deleted chat's worker from its parent chat, keeping its workspace there", async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-tree-host-'))
  const orchestration = new OrchestrationDb(join(dir, 'orchestration.db'))
  db = orchestration
  chatWorker(orchestration, KEPT, 'wt-kept')
  chatWorker(orchestration, DELETED, 'wt-deleted')
  const bot = makeTestBot()
  const host: BotChatTreeHost = {
    bots: () => [bot],
    // The parent chat's link makes it one of the bot's, so its Dispatches are the bot's.
    externalConversations: () => [parentChatLink],
    chatTabs: async () => [],
    statusRows: () => [],
    automations: () => [],
    automationRuns: () => new Map(),
    recordedWorkers: async () => [],
    sessionRecords: async () => null,
    db: () => orchestration,
    dispatchWorkers: async () => [],
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
    chatDeleted: (sessionId) => sessionId === DELETED
  }

  const tree = await readBotChatTree(host, { botId: bot.id })

  const workers = tree.chats.flatMap((chat) => chat.finished)
  expect(workers.map((worker) => worker.title)).toEqual([KEPT])
  expect(tree.chats.reduce((total, chat) => total + chat.finishedTotal, 0)).toBe(1)
  expect(tree.workspaceChats).toEqual({ 'wt-kept': '', 'wt-deleted': '' })
})

it('tells the bot a deleted worker chat in its own workspace worked for', () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-tree-index-'))
  const orchestration = new OrchestrationDb(join(dir, 'orchestration.db'))
  db = orchestration
  chatWorker(orchestration, DELETED, 'wt-deleted')
  const bot = makeTestBot()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the index reads only the id and workspace of a record outside the bot's home.
  const worker = {
    sessionId: DELETED,
    location: { workspaceId: 'wt-deleted' }
  } as unknown as AgentSessionConversationView
  const records = new Map<string, AgentSessionConversationView>([[DELETED, worker]])
  let committed: (ids: readonly string[], tabsChanged: boolean) => void = () => {}
  const changed = vi.fn()
  const index = createBotChatTreeIndex({
    bots: () => [bot],
    records: () => ({
      getRecord: (id) => records.get(id) ?? null,
      listRecords: () => [...records.values()],
      onRecordsChanged: (listener) => {
        committed = listener
        return () => {}
      }
    }),
    db: () => orchestration,
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
    inputs: () => ({
      bot,
      workspaceId: folderWorkspaceKey(bot.folderWorkspaceId),
      links: [parentChatLink],
      automationById: new Map(),
      runs: []
    }),
    changed
  })
  index.base(bot)

  records.delete(DELETED)
  committed([DELETED], false)

  expect(changed).toHaveBeenCalledWith({ botIds: [bot.id], kinds: ['chats'] })
  index.dispose()
})

it("tells the bot when its chat's tab moves to or from the background, and not on a commit that moved none", () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-tree-index-'))
  const orchestration = new OrchestrationDb(join(dir, 'orchestration.db'))
  db = orchestration
  const bot = makeTestBot()
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: CHAT }))
  const chat = agentSessionConversationView({
    ...base,
    location: { ...base.location, workspaceId: home }
  })
  const retired = new Set<string>()
  const background = new Set<string>()
  let committed: (ids: readonly string[], tabsChanged: boolean) => void = () => {}
  const changed = vi.fn()
  const index = createBotChatTreeIndex({
    bots: () => [bot],
    records: () => ({
      getRecord: (id) => (id === CHAT ? chat : null),
      listRecords: () => [chat],
      isSessionTabRetired: (id) => retired.has(id),
      isSessionInBackground: (id) => background.has(id),
      onRecordsChanged: (listener) => {
        committed = listener
        return () => {}
      }
    }),
    db: () => orchestration,
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
    inputs: () => ({ bot, workspaceId: home, links: [], automationById: new Map(), runs: [] }),
    changed
  })
  index.base(bot)

  committed([], true)
  expect(changed).not.toHaveBeenCalled()

  retired.add(CHAT)
  background.add(CHAT)
  committed([], true)
  expect(changed).toHaveBeenCalledWith({ botIds: [bot.id], kinds: ['chats'] })

  retired.clear()
  background.clear()
  committed([], true)
  expect(changed).toHaveBeenCalledTimes(2)
  expect(changed).toHaveBeenLastCalledWith({ botIds: [bot.id], kinds: ['chats'] })
  index.dispose()
})
