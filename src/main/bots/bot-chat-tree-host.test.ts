import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import type { ActivityMarks } from '../../shared/agent-status/activity-marks/activity-mark-patch'
import type { AgentStatusIpcPayload } from '../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { AgentListVerdict } from '../../shared/agent-status/presentation/agent-list-status'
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
import { searchBotChats } from './bot-chat-search-host'
import { readBotChatTree, readBotChatTreeParts, type BotChatTreeHost } from './bot-chat-tree-host'
import { createBotChatTreeIndex } from './bot-chat-tree-index'
import { resolveVisibleWorkspaceOriginChats } from './bot-workspace-origin-chats'

const CHAT = testOrcaSessionId('parent-chat')
const KEPT = testOrcaSessionId('kept-worker')
const DELETED = testOrcaSessionId('deleted-worker')

let dir: string | undefined
let db: OrchestrationDb | undefined
afterEach(() => {
  db?.close()
  db = undefined
  if (dir) {
    rmSync(dir, { recursive: true, force: true })
    dir = undefined
  }
})

/** A settled Dispatch `creator` started, whose worker ran in its own chat in `worktreeId`. */
function chatWorker(
  orchestration: OrchestrationDb,
  worker: typeof KEPT,
  worktreeId: string,
  { creator = CHAT, spec = worker }: { creator?: typeof CHAT; spec?: string } = {}
): string {
  const dispatch = orchestration.createDispatchContext({
    taskId: orchestration.createTask({ runId: 'run_legacy_local', spec }).id,
    assigneeHandle: formatOrcaSessionAddress(worker),
    creator: { kind: 'session', orcaSessionId: creator },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  orchestration.db
    .prepare(
      "INSERT INTO worker_dispatches (dispatch_id, state, worktree_id) VALUES (?, 'stopped', ?)"
    )
    .run(dispatch.id, worktreeId)
  orchestration.failDispatch(dispatch.id, 'stopped')
  return dispatch.id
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

it('matches deduplicated home worker chats by chat title, preview, and transcript without duplicating shown chats', async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-search-'))
  const orchestration = new OrchestrationDb(join(dir, 'orchestration.db'))
  db = orchestration
  const bot = makeTestBot()
  const home = folderWorkspaceKey(bot.folderWorkspaceId)
  const parentWorker = testOrcaSessionId('parent-worker')
  const grandchildWorker = testOrcaSessionId('grandchild-worker')

  const olderLeafDispatchId = chatWorker(orchestration, KEPT, home, { spec: 'Earlier audit pass' })
  orchestration.db
    .prepare("UPDATE dispatch_contexts SET completed_at = '2026-01-01 00:00:00' WHERE id = ?")
    .run(olderLeafDispatchId)
  const leafDispatchId = chatWorker(orchestration, KEPT, home, { spec: 'Audit login flow' })
  chatWorker(orchestration, DELETED, home, { spec: 'Deleted task' })
  chatWorker(orchestration, parentWorker, home, { spec: 'Parent worker task' })
  const grandchildDispatchId = chatWorker(orchestration, grandchildWorker, home, {
    creator: parentWorker,
    spec: 'Grandchild task'
  })

  const makeRecord = (
    sessionId: typeof CHAT,
    conversationName: string,
    reply: string,
    at: number
  ): AgentSessionConversationView => {
    const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
    return agentSessionConversationView({
      ...base,
      conversationName,
      lastTurn: { prompt: 'Run', reply, at, state: 'settled' },
      location: { ...base.location, workspaceId: home }
    })
  }
  const records = new Map<string, AgentSessionConversationView>(
    [
      makeRecord(CHAT, 'Sprint planning', 'Starting workers', 100),
      makeRecord(KEPT, 'OAuth refresh fix', 'Found PKCE verifier mismatch', 200),
      makeRecord(parentWorker, 'Parent worker chat', 'Delegating sub-check', 300),
      makeRecord(grandchildWorker, 'Grandchild chat title', 'Sub-check done', 400)
    ].map((record) => [record.sessionId, record])
  )

  const treeHost: BotChatTreeHost = {
    bots: () => [bot],
    externalConversations: () => [],
    chatTabs: async () => [],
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
    backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
    chatDeleted: (sessionId) => sessionId === DELETED
  }

  const parts = await readBotChatTreeParts(treeHost, { botId: bot.id })
  // Leaf worker chats are deduplicated from the tree; a worker chat with its own worker stays shown.
  expect(parts.tree.chats.map((chat) => chat.chatId)).toEqual(
    expect.arrayContaining([CHAT, parentWorker])
  )
  expect(parts.tree.chats.map((chat) => chat.chatId)).not.toContain(KEPT)
  expect(parts.tree.chats.map((chat) => chat.chatId)).not.toContain(grandchildWorker)

  const searchWith = (query: string, contentHits: readonly string[] = []) =>
    searchBotChats(
      {
        bots: treeHost.bots,
        treeParts: async () => parts,
        contentMatches: async () => contentHits,
        dispatchWorkers: treeHost.dispatchWorkers
      },
      { botId: bot.id, query }
    )

  // Worker-chat-specific title (distinct from task title) matches its worker row under the parent chat.
  const byTitle = await searchWith('OAuth refresh')
  expect(byTitle.matches).toEqual([{ chatId: CHAT, workerKeys: [`worker:${leafDispatchId}`] }])
  expect(byTitle.chats[0]?.finished.map((worker) => worker.key)).toEqual([
    `worker:${leafDispatchId}`
  ])

  // Worker-chat preview matches even when the transcript index returns nothing.
  const byPreview = await searchWith('PKCE verifier')
  expect(byPreview.matches).toEqual([{ chatId: CHAT, workerKeys: [`worker:${leafDispatchId}`] }])

  // Worker-chat transcript match resolves to its worker row under the parent chat.
  const byTranscript = await searchWith('nonce-rotation-token', [KEPT])
  expect(byTranscript.matches).toEqual([{ chatId: CHAT, workerKeys: [`worker:${leafDispatchId}`] }])

  // Nested hidden worker chat matches under the worker chat that started it.
  const byNestedTranscript = await searchWith('grandchild-token', [grandchildWorker])
  expect(byNestedTranscript.matches).toEqual([
    { chatId: parentWorker, workerKeys: [`worker:${grandchildDispatchId}`] }
  ])

  // A deleted worker chat never leaks back into search results.
  const deletedHit = await searchWith('deleted-token', [DELETED])
  expect(deletedHit.matches).toEqual([])

  // A worker chat that stays shown in the tree matches once as a chat row, not twice as a worker row.
  const shownWorkerHit = await searchWith('Parent worker chat', [parentWorker])
  expect(shownWorkerHit.matches).toEqual([{ chatId: parentWorker, workerKeys: null }])
})

it('remaps hidden worker origins and drops deleted origins from workspaceOriginChats', () => {
  const resolved = resolveVisibleWorkspaceOriginChats(
    {
      'wt-from-hidden-worker': KEPT,
      'wt-from-visible-chat': CHAT,
      'wt-from-deleted-chat': testOrcaSessionId('gone-chat'),
      'wt-from-orphan-hidden': DELETED
    },
    [{ chatId: CHAT }],
    [{ chatId: KEPT }, { chatId: DELETED }],
    [{ chatId: CHAT, dispatch: { workerSessionId: KEPT } }],
    (sessionId) => sessionId
  )
  expect(resolved).toEqual({
    'wt-from-hidden-worker': CHAT,
    'wt-from-visible-chat': CHAT
  })
})

it('derives headless bot chat unread from windowless host marks and defers to window verdicts when present', async () => {
  dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-tree-unread-'))
  const orchestration = new OrchestrationDb(join(dir, 'orchestration.db'))
  db = orchestration
  const bot = makeTestBot()
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId: CHAT }))
  const record = agentSessionConversationView({
    ...base,
    conversationName: 'Bot chat',
    lastTurn: { prompt: 'Check status', reply: 'Done', at: 1_000, state: 'settled' },
    location: { ...base.location, workspaceId: folderWorkspaceKey(bot.folderWorkspaceId) }
  })
  const paneKey = chatPaneKey(CHAT)
  const empty: ActivityMarks = {
    acknowledgedAgentsByPaneKey: {},
    activityClearedAtByPaneKey: {},
    manuallyUnreadTurnsByPaneKey: {}
  }

  const readUnread = async (
    windowlessMarks: ActivityMarks | null,
    verdicts?: Readonly<Record<string, AgentListVerdict>>,
    withStatusRow = true
  ): Promise<boolean> => {
    const host: BotChatTreeHost = {
      bots: () => [bot],
      externalConversations: () => [],
      chatTabs: async () => [],
      statusRows: () =>
        withStatusRow
          ? [
              // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: overlayBotChats reads only status state, turn timestamps and paneKey.
              {
                paneKey,
                state: 'done',
                stateStartedAt: 1_000,
                receivedAt: 1_000
              } as AgentStatusIpcPayload
            ]
          : [],
      automations: () => [],
      automationRuns: () => new Map(),
      recordedWorkers: async () => [],
      sessionRecords: async () => ({
        getRecord: (id) => (id === CHAT ? record : null),
        listRecords: () => [record],
        isSessionTabRetired: () => !withStatusRow
      }),
      db: () => orchestration,
      dispatchWorkers: async () => [],
      backgroundRuns: { botOfLook: () => null, botOfTidyUp: () => null },
      agentListVerdicts: () => verdicts,
      windowlessMarks: () => windowlessMarks
    }
    const tree = await readBotChatTree(host, { botId: bot.id })
    return tree.chats.find((chat) => chat.chatId === CHAT)!.unread
  }

  expect(await readUnread(empty)).toBe(true)
  expect(await readUnread(empty, undefined, false)).toBe(false)
  expect(await readUnread({ ...empty, acknowledgedAgentsByPaneKey: { [paneKey]: 1_000 } })).toBe(
    false
  )
  expect(await readUnread({ ...empty, activityClearedAtByPaneKey: { [paneKey]: 1_000 } })).toBe(
    false
  )
  expect(
    await readUnread(null, {
      [paneKey]: {
        listed: true,
        status: 'done',
        unread: false,
        clearable: true,
        sortAt: 1_000,
        title: 'Chat'
      }
    })
  ).toBe(false)
})
