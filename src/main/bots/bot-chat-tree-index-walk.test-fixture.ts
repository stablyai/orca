// A chat-tree index whose rebuilds walk on the orchestration reader: the real reader client, request
// queue and thread handler, behind the same asynchronous boundary, with a walk's answer held on demand.
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, vi } from 'vitest'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import {
  agentSessionConversationView,
  type AgentSessionConversationView
} from '../../shared/agent-session/lifecycle/leases/agent-session-conversation-view'
import {
  agentSessionLeaseFixture,
  agentSessionRecordFixture
} from '../../shared/agent-session/lifecycle/records/agent-session-record.test-fixture'
import type { Bot } from '../../shared/bot-types'
import type { BotChangeScope } from '../../shared/bots/bot-change-scope'
import { folderWorkspaceKey } from '../../shared/workspace/identity/workspace-scope'
import type { AgentSessionRecordReader } from '../runtime/orchestration/addressing/session-lineage/structured-session-lineage'
import { DISPATCH_LINKS_CREATED_BY_ANY_SQL } from '../runtime/orchestration/db/dispatch-context/dispatch-link-walk'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import { OrchestrationReaderClient } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import {
  closeOrchestrationReader as closeReaderConnection,
  handleOrchestrationRead
} from '../runtime/orchestration/db/reader-worker/orchestration-reader-entry'
import type { OrchestrationReaderRequest } from '../runtime/orchestration/db/reader-worker/orchestration-reader-protocol'
import { inProcessWorker } from '../worker-threads/in-process-worker.test-fixture'
import type { BotChatInputs } from './bot-chat-tree-base'
import { createBotChatTreeIndex } from './bot-chat-tree-index'
import { BotLookAroundStore } from './bot-look-around-store'
import { makeTestBot } from './bot.test-fixture'

export const CHAT = testOrcaSessionId('chat-session')
/** Every read's budget unless a harness says otherwise: room for a held walk to be released. */
const READ_TIMEOUT_MS = 5_000
const HOME = 'home-1'

const cleanups: (() => void)[] = []
/** For each test file's afterEach. */
export function cleanupWalkHarnesses(): void {
  vi.useRealTimers()
  closeReaderConnection()
  for (const cleanup of cleanups.splice(0).toReversed()) {
    cleanup()
  }
}

export function openDb(): { db: OrchestrationDb; path: string } {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-tree-walk-'))
  const path = join(dir, 'orchestration.db')
  const db = new OrchestrationDb(path)
  cleanups.push(() => {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  })
  return { db, path }
}

let nextId = 0
/** A Dispatch the session created, written as any writer's, so the row's trigger tells the index. */
export function insertDispatch(db: OrchestrationDb, creatorSession: string): string {
  nextId += 1
  const id = `ctx_walk${String(nextId).padStart(8, '0')}`
  db.db
    .prepare("INSERT INTO tasks (id, spec, task_title, status) VALUES (?, 'spec', ?, 'completed')")
    .run(`task_${id}`, id)
  db.db
    .prepare(
      "INSERT INTO dispatch_contexts (id, task_id, creator_orca_session_id, status) VALUES (?, ?, ?, 'completed')"
    )
    .run(id, `task_${id}`, creatorSession)
  return id
}

/** A named chat record, in the bot's home unless `workspaceId` says otherwise. */
export function chatRecord(
  sessionId: string,
  name: string,
  workspaceId = folderWorkspaceKey(HOME)
): AgentSessionConversationView {
  const base = agentSessionRecordFixture(agentSessionLeaseFixture({ sessionId }))
  return agentSessionConversationView({
    ...base,
    location: { ...base.location, workspaceId },
    conversationName: name
  })
}

export const turn = (): Promise<void> => new Promise((resolve) => setImmediate(resolve))

export function frontierQueries(prepare: { mock: { calls: unknown[][] } }): number {
  return prepare.mock.calls.filter(([sql]) => sql === DISPATCH_LINKS_CREATED_BY_ANY_SQL).length
}

/** `readTimeoutMs` is every read's budget; `walkTimeoutMs`, the walk's, defaults to it. */
export function walkHarness(
  options: { readTimeoutMs?: number; walkTimeoutMs?: number; idle?: () => boolean } = {}
) {
  let db = openDb().db
  const walks: OrchestrationReaderRequest[] = []
  // Each read runs on arrival, its snapshot then, as on the thread; a held answer waits for release().
  let holding = false
  const held: (() => void)[] = []
  const worker = inProcessWorker<OrchestrationReaderRequest>(async (request) => {
    walks.push(request)
    const response = handleOrchestrationRead(request)
    if (holding) {
      await new Promise<void>((resolve) => held.push(resolve))
    }
    return response
  })
  const readTimeoutMs = options.readTimeoutMs ?? READ_TIMEOUT_MS
  const client = new OrchestrationReaderClient(worker.factory, readTimeoutMs, {
    dispatchLinkWalk: options.walkTimeoutMs ?? readTimeoutMs
  })
  cleanups.push(() => client.dispose())
  const bot = makeTestBot({ id: 'bot-1', folderWorkspaceId: HOME })
  const other = makeTestBot({ id: 'bot-2', folderWorkspaceId: 'home-2' })
  let bots: Bot[] = [bot]
  let now = 1_000_000
  let title: string | undefined
  const notices: BotChangeScope[] = []
  let views = new Map<string, AgentSessionConversationView>()
  const listeners = new Set<(sessionIds: readonly string[], tabsChanged: boolean) => void>()
  // Each opening of the store has its own commit hook, which is how a reader tells a store opened anew.
  const openStore = (): AgentSessionRecordReader => ({
    getRecord: (sessionId) => views.get(sessionId) ?? null,
    listRecords: () => [...views.values()],
    onRecordsChanged: (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    }
  })
  let records = openStore()
  const inputs = (of: Bot): BotChatInputs => ({
    bot: of,
    workspaceId: folderWorkspaceKey(of.folderWorkspaceId),
    // The chat a connector conversation runs in: its session's Dispatches are the bot's.
    links:
      of.id === bot.id
        ? [
            {
              source: 'slack',
              externalId: 'C1',
              sessionId: CHAT,
              agent: 'claude',
              paneKey: 'p',
              createdAt: 0,
              ...(title ? { title } : {})
            }
          ]
        : [],
    automationById: new Map(),
    runs: []
  })
  const index = createBotChatTreeIndex({
    bots: () => bots,
    records: () => records,
    db: () => db,
    backgroundRuns: new BotLookAroundStore({ read: () => null, write: async () => {} }, () => {}),
    inputs,
    changed: (scope) => notices.push(scope),
    ...(options.idle ? { idle: options.idle } : {}),
    now: () => now,
    walkReader: () => client
  })
  cleanups.push(() => index.dispose())
  const follow = (target: OrchestrationDb) => {
    target.workerStatusListener = (id, change) => index.dispatchLinkChanged(id, change)
  }
  follow(db)
  // The walks of the bot's history; a notice's background read of the other bot walks its own.
  const walksOfBot = () =>
    walks.filter(
      (walk) => walk.read === 'dispatchLinkWalk' && walk.args.creators.orcaSessionIds.includes(CHAT)
    )
  return {
    index,
    client,
    controls: worker.controls,
    walks,
    notices,
    bot,
    other,
    inputs,
    get db() {
      return db
    },
    swapDb(next: OrchestrationDb) {
      follow(next)
      db = next
    },
    setBots(next: Bot[]) {
      bots = next
    },
    /** Renames the bot's connector chat, which changes its inputs key. */
    setTitle(next: string) {
      title = next
    },
    /** The record store commits this record. */
    commit(view: AgentSessionConversationView) {
      views.set(view.sessionId, view)
      listeners.forEach((listener) => listener([view.sessionId], false))
    },
    /** The record store opens anew holding only these records; no commit is told. */
    reopenStore(next: AgentSessionConversationView[]) {
      views = new Map(next.map((view) => [view.sessionId, view]))
      records = openStore()
    },
    advance(ms: number) {
      now += ms
    },
    hold() {
      holding = true
    },
    release() {
      holding = false
      held.splice(0).forEach((resolve) => resolve())
    },
    walksOfBot,
    walkArrived: (count: number) => vi.waitFor(() => expect(walksOfBot()).toHaveLength(count))
  }
}
