import { afterAll, afterEach, expect, it } from 'vitest'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { setStructuredAgentSessionHost } from '../../../../native-chat/agent-session-wire/host/structured-agent-session-registry'
import { OrchestrationDb } from '../../db/orchestration-db'
import '../../db/contract-constants'
import '../../db/messages/mailbox-routing-page'
import '../../db/dispatch-row-writer'
import '../../db/attempt-outcome-projection'
import { settleChatWork } from './ended-chat'

const coordinator = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a21')
const worker = testOrcaSessionId('7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a22')

const record = (sessionId: string) => ({
  sessionId,
  location: { workspaceId: 'repo::/a', executionHostId: 'local' },
  ownerObservation: { claimStatus: 'released', deathEvidence: {} },
  providerHandleChain: [],
  conversationName: 'Chat'
})
const records = new Map<string, ReturnType<typeof record>>(
  [coordinator, worker].map((id) => [id, record(id)])
)

const dir = mkdtempSync(join(tmpdir(), 'ended-chat-'))
afterEach(() => setStructuredAgentSessionHost(null))
afterAll(() => rmSync(dir, { recursive: true, force: true }))

function snapshot(db: OrchestrationDb) {
  return ['runs', 'dispatch_contexts', 'tasks', 'worker_presence', 'messages'].map((table) =>
    db.db.prepare(`SELECT * FROM ${table} ORDER BY rowid`).all()
  )
}

it('settles a chat that ends holding work once: one report, its Runs unbound, then no writes', () => {
  const get = (id: string) => records.get(id) ?? null
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the record reads settling a chat uses.
  setStructuredAgentSessionHost({
    deps: {
      store: {
        readOnly: false,
        getConversation: get,
        getRecord: get,
        listConversations: () => [...records.values()],
        latestClearedFrom: () => null
      }
    }
  } as never)
  const db = new OrchestrationDb(join(dir, 'orchestration.db'))
  const run = (session: typeof coordinator) =>
    db.createRun({
      objective: 'test',
      coordinatorHandle: null,
      coordinatorPaneKey: null,
      coordinatorOrcaSessionId: session
    })
  const parent = run(coordinator)
  const task = db.createTask({ runId: parent.id, spec: 'work' })
  const dispatch = db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: `orca_session_id:${worker}`,
    creator: { kind: 'system' },
    maxDepth: 5
  })
  const owned = run(worker)
  const deps = {
    getDb: () => db,
    isWaitingForMail: () => false,
    notify: () => {},
    bots: () => []
  }

  settleChatWork(db, 'epoch', worker, 'closed', deps)

  expect(db.getDispatchContextById(dispatch.id)?.status).toBe('failed')
  expect(db.getTask(task.id)?.status).toBe('ready')
  const reports = db.db
    .prepare('SELECT COUNT(*) AS n FROM messages WHERE to_handle = ?')
    .get(`run:${parent.id}`)
  expect(reports?.n).toBe(1)
  expect(db.getRun(owned.id)?.coordinator_orca_session_id).toBeNull()
  expect(db.getRun(parent.id)?.coordinator_orca_session_id).toBe(coordinator)

  // Closing or deleting it again, or a bot list that can't be read, writes nothing more.
  const settled = snapshot(db)
  settleChatWork(db, 'epoch', worker, 'closed', deps)
  settleChatWork(db, 'epoch', worker, 'deleted', deps)
  settleChatWork(db, 'epoch', coordinator, 'closed', { ...deps, bots: () => undefined })
  expect(snapshot(db)).toEqual(settled)
  db.close()
})
