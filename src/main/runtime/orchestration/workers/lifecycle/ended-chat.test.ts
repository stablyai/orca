import { afterAll, afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import type { OrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { readWorkerPresence } from '../../db/worker-presence/worker-presence-store'
import { endedChatSkips, holdsOnlyRepairMail, settleEndedChats } from './ended-chat'
import {
  canResumeEvictedIdleChat,
  readRepairMailWith
} from '../../mailbox/structured-pointer/restored-mail-admission'
import { QuestionReconciler } from '../../mailbox/questions/question-reconciler'
import { workerAskNotices } from '../../../rpc/methods/orchestration/messaging/worker-ask-notices'

const closed = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a21')
const removed = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a22')
const deleted = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a23')
const open = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a24')
const terminalAgent = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a25')
const botChat = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a26')
const renamed = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a27')

const record = (sessionId: string, workspaceId: string) => ({
  sessionId,
  location: { workspaceId, executionHostId: 'local' },
  ownerObservation: { claimStatus: 'released', deathEvidence: {} },
  providerHandleChain: [],
  conversationName: 'Chat'
})
const records = new Map(
  [
    record(closed, 'repo::/a'),
    record(removed, 'repo::/gone'),
    record(open, 'repo::/a'),
    record(botChat, 'bot-home'),
    record(renamed, 'folder:old')
  ].map((r) => [r.sessionId, r])
)
const tabless = new Set<string>([closed, botChat])

const dir = mkdtempSync(join(tmpdir(), 'ended-chat-'))
afterEach(() => setStructuredAgentSessionHost(null))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function installHost() {
  const get = (id: string) => records.get(id) ?? null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reads a chat's end is derived from.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        readOnly: false,
        getConversation: get,
        getRecord: get,
        listConversations: () => [...records.values()],
        getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] }),
        isSessionTabRetired: (id: string) => tabless.has(id),
        isSessionInBackground: () => false,
        isSessionUnreadable: () => false,
        latestClearedFrom: () => null,
        deletedChats: { hasSession: (id: string) => id === deleted }
      },
      isWorkspaceGone: (workspaceId: string) => ['repo::/gone', 'folder:old'].includes(workspaceId)
    },
    reads: { agentStarting: () => false },
    hasSession: () => false,
    agentRunning: () => false
  } as never)
}

function snapshot(db: OrchestrationDb) {
  return ['runs', 'dispatch_contexts', 'tasks', 'worker_presence', 'messages'].map((table) =>
    db.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
  )
}

it('settles each ended chat once from saved rows and leaves every other holder alone', async () => {
  installHost()
  const file = join(dir, 'orchestration.db')
  let db = new OrchestrationDb(file)
  const run = (session: OrcaSessionId) =>
    db.createRun({
      objective: 'test',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: session
    })
  const coordinator = run(open)
  const assign = (session: string) =>
    db.createDispatchContext({
      taskId: db.createTask({ runId: coordinator.id, spec: 'work' }).id,
      assigneeHandle: `orca_session_id:${session}`,
      creator: { kind: 'system' },
      maxDepth: 5
    })
  const ended = [assign(closed), assign(removed), assign(deleted)]
  const kept = [assign(open), assign(terminalAgent), assign(botChat), assign(renamed)]
  const unbound = [run(closed), run(removed), run(deleted)]
  const untouched = [run(terminalAgent), run(botChat), run(renamed)]

  const delivered: string[] = []
  const deps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
  const skip = {
    botHome: (w: string) => w === 'bot-home',
    renamed: (w: string) => w === 'folder:old'
  }
  const settle = () =>
    settleEndedChats(
      db,
      'epoch',
      deps,
      skip,
      () => true,
      (mailbox) => delivered.push(mailbox)
    )
  await settle()

  expect(ended.map((d) => db.getDispatchContextById(d.id)?.status)).toEqual([
    'failed',
    'failed',
    'failed'
  ])
  for (const dispatch of ended) {
    expect(readWorkerPresence(db, dispatch.id)?.presence).toBe('gone')
  }
  // An abandoned assignment holds its Task for a person, as abandon does.
  expect(ended.map((d) => db.getTask(d.task_id)?.status)).toEqual(['ready', 'blocked', 'ready'])
  // One lost report per ended worker, offered only as restored mail.
  const reports = db.db
    .prepare('SELECT COUNT(*) AS n FROM messages WHERE to_handle = ?')
    .get(`run:${coordinator.id}`)
  expect(reports?.n).toBe(3)
  expect(delivered).toEqual([
    `run:${coordinator.id}`,
    `run:${coordinator.id}`,
    `run:${coordinator.id}`
  ])
  for (const dispatch of kept) {
    expect(db.getDispatchContextById(dispatch.id)?.status).toBe(dispatch.status)
  }
  for (const r of unbound) {
    expect(db.getRunRaw(r.id)?.coordinator_orca_session_id).toBeNull()
  }
  for (const r of [coordinator, ...untouched]) {
    expect(db.getRunRaw(r.id)?.coordinator_orca_session_id).toBe(r.coordinator_orca_session_id)
  }

  // A later start reopens the same file: nothing is left to settle and nothing is said again.
  db.close()
  db = new OrchestrationDb(file)
  const before = snapshot(db)
  delivered.length = 0
  await settle()
  expect(snapshot(db)).toEqual(before)
  expect(delivered).toEqual([])
  db.close()
})

const idleCoordinator = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b01')
const closedWorker = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b02')
const closedCoordinator = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b03')
const idleWorker = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b04')
const plainCoordinator = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b05')

it('settling ended chats starts no agent and wakes no chat at this start or any later one', async () => {
  const evicted = (sessionId: string) => ({
    ...record(sessionId, 'repo::/a'),
    lease: { claimStatus: 'released', deathEvidence: { evictedIdle: true } }
  })
  const chats = new Map<string, ReturnType<typeof evicted>>(
    [idleCoordinator, closedWorker, closedCoordinator, idleWorker, plainCoordinator].map((id) => [
      id,
      evicted(id)
    ])
  )
  const ended = new Set<string>([closedWorker, closedCoordinator])
  const get = (id: string) => chats.get(id) ?? null
  const host = {
    deps: {
      store: {
        readOnly: false,
        getConversation: get,
        getRecord: get,
        listConversations: () => [...chats.values()],
        getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] }),
        isSessionTabRetired: (id: string) => ended.has(id),
        isSessionExplicitlyClosed: (id: string) => ended.has(id),
        isSessionInBackground: () => false,
        isSessionUnreadable: () => false,
        latestClearedFrom: () => null,
        deletedChats: { hasSession: () => false }
      },
      isWorkspaceGone: () => false
    },
    reads: { agentStarting: () => false },
    hasSession: () => false,
    agentRunning: () => false
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reads a chat's end and a launch resume are derived from.
  setStructuredAgentSessionHost(host as never)

  const file = join(dir, 'restarts.db')
  let db = new OrchestrationDb(file)
  readRepairMailWith((mailbox) => holdsOnlyRepairMail(db, mailbox))
  const run = (session: OrcaSessionId) =>
    db.createRun({
      objective: 'test',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: session
    })
  const assign = (runId: string, session: string) =>
    db.createDispatchContext({
      taskId: db.createTask({ runId, spec: 'work' }).id,
      assigneeHandle: `orca_session_id:${session}`,
      creator: { kind: 'system' },
      maxDepth: 5
    })
  // An idle-evicted coordinator whose worker's chat was closed with mail unread, and an idle-evicted
  // worker that asked a coordinator whose chat was closed.
  const reported = run(idleCoordinator)
  const lost = assign(reported.id, closedWorker)
  db.insertMessage({ from: 'orca', to: `dispatch:${lost.id}`, subject: 'Also check X', body: '' })
  const asked = run(closedCoordinator)
  const worker = assign(asked.id, idleWorker)
  db.createQuestion({
    runId: asked.id,
    dispatchId: worker.id,
    askerHandle: `orca_session_id:${idleWorker}`,
    question: 'Red or blue?'
  })
  // Mail whose payload is not JSON is ordinary mail.
  const plain = `run:${run(plainCoordinator).id}`
  db.insertMessage({ from: 'orca', to: plain, subject: 'Hi', body: '', payload: 'hello' })
  const owners = new Map([
    [`run:${reported.id}`, idleCoordinator],
    [`dispatch:${worker.id}`, idleWorker],
    [plain, plainCoordinator]
  ])

  const woken: string[] = []
  const deps = {
    getDb: () => db,
    isWaitingForMail: () => false,
    notify: (m: string) => woken.push(m)
  }
  const skip = { botHome: () => false, renamed: () => false }
  const start = async () => {
    const reconciler = new QuestionReconciler(db, {
      reads: {
        liveSession: (root) => root,
        chatRunning: async () => false,
        chatReceiving: () => null,
        chatHandingOver: () => false,
        terminal: () => null,
        terminalHandingOver: () => false
      },
      notices: async (taker) =>
        workerAskNotices(
          // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the runtime calls a notice makes.
          {
            getOrchestrationDb: () => db,
            notifyMessageArrived: (mailbox: string) => woken.push(mailbox),
            notifyMessageWaiters: () => false,
            ensureOrchestrationFederationRelay: () => {}
          } as never,
          taker
        ),
      sessionParty: (sessionId) => `session:${sessionId}`,
      terminalParty: () => null
    })
    const stop = reconciler.start()
    await settleEndedChats(
      db,
      'epoch',
      deps,
      skip,
      () => true,
      () => {}
    )
    await reconciler.settled()
    stop()
    // The restored-mail redrive resumes an idle-evicted chat only where admission allows it.
    return db
      .getUndeliveredUnreadMailboxHandles()
      .filter((mailbox) =>
        canResumeEvictedIdleChat(host as never, owners.get(mailbox) ?? '', mailbox)
      )
  }

  for (let restart = 0; restart < 3; restart++) {
    expect(await start()).toEqual([plain])
    expect(woken).toEqual([])
    db.close()
    db = new OrchestrationDb(file)
  }
  // The repair wrote a lost report with its unread-mail bounce, and a notice, all still unread.
  const unread = (mailbox: string) =>
    db.db
      .prepare('SELECT COUNT(*) AS n FROM messages WHERE to_handle = ? AND read = 0')
      .get(mailbox)?.n
  expect([...owners.keys()].map(unread)).toEqual([2, 1, 1])

  // Any other unread mail in those mailboxes resumes its chat at launch, as before.
  for (const [mailbox] of owners) {
    db.insertMessage({ from: 'orca', to: mailbox, subject: 'Still there?', body: '' })
  }
  expect((await start()).sort()).toEqual([...owners.keys()].sort())
  db.close()
})

it('leaves a chat on any earlier id of a live workspace, even one renamed during the pass', async () => {
  const moved = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0c01')
  const upgraded = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0c02')
  const removedHere = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0c03')
  const chats = new Map<string, ReturnType<typeof record>>([
    [moved, record(moved, 'repo-old::/a')],
    [upgraded, record(upgraded, 'folder:f')],
    [removedHere, record(removedHere, 'repo::/gone')]
  ])
  const get = (id: string) => chats.get(id) ?? null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the reads a chat's end is derived from.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        readOnly: false,
        getConversation: get,
        getRecord: get,
        listConversations: () => [...chats.values()],
        getVisibleSessionTabIndex: () => ({ present: true, sessionIds: [] }),
        isSessionTabRetired: () => false,
        isSessionInBackground: () => false,
        isSessionUnreadable: () => false,
        latestClearedFrom: () => null,
        deletedChats: { hasSession: () => false }
      },
      // The catalog reads every one of these ids as gone until its chats are rekeyed.
      isWorkspaceGone: () => true
    },
    reads: { agentStarting: () => false },
    hasSession: () => false,
    agentRunning: () => false
  } as never)
  const meta: Record<string, { priorWorktreeIds?: string[] }> = {
    'repo-new::/a': { priorWorktreeIds: ['repo-old::/a'] }
  }
  const db = new OrchestrationDb(join(dir, 'renamed.db'))
  const runId = db.createRun({
    objective: 'test',
    coordinatorHandle: null,
    coordinatorPaneKey: null,
    coordinatorOrcaSessionId: open
  }).id
  const [kept, upgrading, settled] = [moved, upgraded, removedHere].map((session) =>
    db.createDispatchContext({
      taskId: db.createTask({ runId, spec: 'work' }).id,
      assigneeHandle: `orca_session_id:${session}`,
      creator: { kind: 'system' },
      maxDepth: 5
    })
  )
  const skip = endedChatSkips({ getAllWorktreeMeta: () => meta as never }, () => [])
  const deps = { getDb: () => db, isWaitingForMail: () => false, notify: () => {} }
  await settleEndedChats(
    db,
    'epoch',
    deps,
    skip,
    () => {
      // The folder becomes a repo once the pass has begun.
      meta['repo::/f'] = { priorWorktreeIds: ['folder:f'] }
      return true
    },
    () => {}
  )
  expect([kept, upgrading, settled].map((d) => db.getDispatchContextById(d.id)?.status)).toEqual([
    'dispatched',
    'dispatched',
    'failed'
  ])
  db.close()
})
