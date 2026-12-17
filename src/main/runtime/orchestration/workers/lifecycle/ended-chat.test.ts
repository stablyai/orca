import { afterEach, expect, it } from 'vitest'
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
import { settleEndedChats } from './ended-chat'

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
afterEach(() => {
  setStructuredAgentSessionHost(null)
  rmSync(dir, { recursive: true, force: true })
})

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
