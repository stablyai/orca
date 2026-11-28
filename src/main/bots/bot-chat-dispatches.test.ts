import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterEach, describe, expect, it } from 'vitest'
import { testOrcaSessionId } from '../../shared/agent-session/identity/orca-session-address-test-fixture'
import { OrchestrationDb } from '../runtime/orchestration/db/orchestration-db'
import '../runtime/orchestration/db/contract-constants'
import '../runtime/orchestration/db/messages/mailbox-routing-page'
import '../runtime/orchestration/db/dispatch-row-writer'
import '../runtime/orchestration/db/attempt-outcome-projection'
import { BotDispatchPlacement, botDispatches, workerRecordDispatchIds } from './bot-chat-dispatches'
import {
  closeOrchestrationReader as closeReaderConnection,
  handleOrchestrationRead
} from '../runtime/orchestration/db/reader-worker/orchestration-reader-entry'
import { orchestrationDbFile } from '../runtime/orchestration/db/reader-worker/orchestration-reader-client'
import type { DispatchCreatorLink } from '../runtime/orchestration/db/dispatch-context/dispatch-links-by-id'
import { readDispatchLinksCreatedByAny } from '../runtime/orchestration/db/dispatch-context/dispatch-link-walk'
import { openRemoteRunLink } from '../runtime/orchestration/db/remote-owned/remote-run-links'
import {
  recordRemoteStart,
  reserveRemotePlacement
} from '../runtime/orchestration/db/remote-owned/remote-placements'
import { placeBotChatDispatches } from '../../shared/bots/bot-chat-tree-model'
import { botWorkspaceChats } from '../../shared/bots/bot-workspace-chats'

const CHAT_SESSION = testOrcaSessionId('chat-session')

const opened: { db: OrchestrationDb; dir: string }[] = []

afterEach(() => {
  closeReaderConnection()
  for (const { db, dir } of opened.splice(0)) {
    db.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

function openDb(): OrchestrationDb {
  const dir = mkdtempSync(join(tmpdir(), 'orca-bot-chat-dispatches-'))
  const db = new OrchestrationDb(join(dir, 'orchestration.db'))
  opened.push({ db, dir })
  return db
}

/** A Dispatch the bot's chat started, failed as the current writers fail one. */
function failedDispatch(db: OrchestrationDb, spec: string): string {
  const task = db.createTask({ runId: 'run_legacy_local', spec })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: `term_${spec}`,
    creator: { kind: 'session', orcaSessionId: CHAT_SESSION },
    maxDepth: Number.MAX_SAFE_INTEGER
  })
  db.failDispatch(dispatch.id, 'boom')
  return dispatch.id
}

function placed(db: OrchestrationDb) {
  return botDispatches(
    db,
    (sessionId) => (sessionId === CHAT_SESSION ? 'chat' : null),
    () => null,
    { orcaSessionIds: [CHAT_SESSION], paneKeys: [] }
  )
}

describe('botDispatches: settle times', () => {
  it('marks a settled Dispatch with no completion time as undated, still ordered by creation', () => {
    const db = openDb()
    const dated = failedDispatch(db, 'dated')
    const legacy = failedDispatch(db, 'legacy')
    // As the first failure writer left a row: failed, with no completion time.
    db.db.prepare('UPDATE dispatch_contexts SET completed_at = NULL WHERE id = ?').run(legacy)
    const row: unknown = db.db
      .prepare("SELECT strftime('%s', created_at) * 1000 AS ms FROM dispatch_contexts WHERE id = ?")
      .get(legacy)
    const createdMs = typeof row === 'object' && row !== null && 'ms' in row ? row.ms : null
    expect(typeof createdMs).toBe('number')

    const byId = new Map(placed(db).map((dispatch) => [dispatch.id, dispatch]))
    // Still a failure: only its time is uncertain.
    expect(byId.get(legacy)).toMatchObject({
      settled: true,
      failed: true,
      undated: true,
      at: createdMs
    })
    expect(byId.get(dated)?.settled).toBe(true)
    expect(byId.get(dated)?.undated).toBeUndefined()
  })
})

/** A Dispatch the bot's chat started on a paired server, which runs it as its own. */
function remoteDispatch(db: OrchestrationDb): string {
  const runId = db.createRun({
    objective: 'o',
    coordinatorHandle: null,
    coordinatorPaneKey: null
  }).id
  const link = openRemoteRunLink(db, runId, {
    environmentId: 'env_server',
    name: 'Server',
    peerFingerprint: 'fp_server',
    homePeerFingerprint: 'fp_home',
    pairingRevision: 1
  })
  reserveRemotePlacement(db, {
    link,
    taskId: 'task_0123456789ab',
    requestKey: 'key',
    create: { spec: 'remote work' },
    creator: { kind: 'session', orcaSessionId: CHAT_SESSION }
  })
  recordRemoteStart(db, {
    conversationId: link.conversation_id,
    taskId: 'task_0123456789ab',
    dispatchId: 'ctx_remote000001',
    requestKey: 'key',
    agent: 'claude',
    worktreeId: 'repo::/server/child'
  })
  return 'ctx_remote000001'
}

describe('botDispatches: a worker started on a paired server', () => {
  it('places it under the chat that started it, as a local one is', () => {
    const db = openDb()
    remoteDispatch(db)

    const remote = placed(db).find((dispatch) => dispatch.id === 'ctx_remote000001')
    expect(remote).toMatchObject({
      chatId: 'chat',
      settled: false,
      worktreeId: 'repo::/server/child',
      serverEnvironmentId: 'env_server',
      agent: 'claude'
    })
    const chats = [
      {
        chatId: 'home',
        title: 'Home',
        origin: 'home' as const,
        live: 'idle' as const,
        lastActiveAt: 0,
        unread: false,
        closed: false
      },
      {
        chatId: 'chat',
        title: 'Chat',
        origin: 'side' as const,
        live: 'idle' as const,
        lastActiveAt: 0,
        unread: false,
        closed: false
      }
    ]
    // Its row is its Dispatch's: no worker record here is read for it, so settled reads stay cached.
    expect(workerRecordDispatchIds(chats, placeBotChatDispatches(chats, [remote!]), [])).toEqual([])
    // The sidebar lists the server's workspace under its chat, not Home.
    expect(botWorkspaceChats(placeBotChatDispatches(chats, [remote!]), [], 'home')).toEqual({
      'repo::/server/child': 'chat'
    })
  })
})

describe("BotDispatchPlacement: the reader thread's walk", () => {
  /** A Dispatch written as any writer's, by its creator and for its worker. */
  function insertDispatch(
    db: OrchestrationDb,
    id: string,
    creator: { session?: string; pane?: string },
    worker: { session?: string; pane?: string }
  ): string {
    db.db
      .prepare(
        "INSERT INTO tasks (id, spec, task_title, status) VALUES (?, 'spec', ?, 'completed')"
      )
      .run(`task_${id}`, id)
    db.db
      .prepare(
        `INSERT INTO dispatch_contexts (id, task_id, creator_orca_session_id, creator_pane_key,
           assignee_orca_session_id, assignee_pane_key, status) VALUES (?, ?, ?, ?, ?, ?, 'completed')`
      )
      .run(
        id,
        `task_${id}`,
        creator.session ?? null,
        creator.pane ?? null,
        worker.session ?? null,
        worker.pane ?? null
      )
    return id
  }

  it('places what the walk on main places: a worker chain, a paired server, a double match, the depth cutoff', () => {
    const db = openDb()
    const remote = remoteDispatch(db)
    // Each worker starts the next, ten deep; worker k's session and pane are both on its Dispatch.
    const session = (k: number) => testOrcaSessionId(`worker-session-${k}`)
    const pane = (k: number) => `tab-worker-${k}:pane-1`
    const chain = Array.from({ length: 10 }, (_, k) =>
      insertDispatch(
        db,
        `ctx_chain${String(k).padStart(7, '0')}`,
        k === 0 ? { session: CHAT_SESSION } : { session: session(k), pane: pane(k) },
        { session: session(k + 1), pane: pane(k + 1) }
      )
    )
    const creators = { orcaSessionIds: [CHAT_SESSION], paneKeys: [] }
    const chatOf = (sessionId: string) => (sessionId === CHAT_SESSION ? 'chat' : null)

    const response = handleOrchestrationRead({
      id: 1,
      path: orchestrationDbFile(db),
      read: 'dispatchLinkWalk',
      args: { creators }
    })
    if (!response.ok) {
      throw new Error(response.error)
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a dispatchLinkWalk read answers with its levels.
    const levels = response.value as DispatchCreatorLink[][]
    const viaReader = new BotDispatchPlacement(chatOf, () => null, creators).placeLevels(levels)
    const onMain = new BotDispatchPlacement(chatOf, () => null, creators).walk(db)

    expect(viaReader.dispatches()).toEqual(onMain.dispatches())
    expect(viaReader.creatorKeys()).toEqual(onMain.creatorKeys())
    // Eight levels deep and no further; every placed one credited to the chat, the remote one too.
    expect(levels).toHaveLength(8)
    expect(viaReader.dispatches().map((dispatch) => dispatch.id)).toEqual(
      expect.arrayContaining([remote, ...chain.slice(0, 8)])
    )
    expect(viaReader.has(chain[8]!)).toBe(false)
    expect(viaReader.dispatches().every((dispatch) => dispatch.chatId === 'chat')).toBe(true)
    // Matched by its creator's session and its pane, a Dispatch comes back once and is placed once.
    expect(
      readDispatchLinksCreatedByAny(db, {
        orcaSessionIds: [session(1)],
        paneKeys: [pane(1)]
      }).filter((link) => link.id === chain[1])
    ).toHaveLength(1)
    const ids = levels.flat().map((link) => link.id)
    expect(new Set(ids).size).toBe(ids.length)
    expect(viaReader.dispatches()).toHaveLength(ids.length)
  })
})
