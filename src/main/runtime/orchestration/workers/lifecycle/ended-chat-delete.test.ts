// Delete settles a chat's work only once its store commit lands.
import { DatabaseSync } from 'node:sqlite'
import { afterEach, expect, it, vi } from 'vitest'
import { formatOrcaSessionAddress } from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionRecordFixture } from '../../../../native-chat/testing/agent-session-record-test-fixture'
import { journalDomainDatabasePath } from '../../../../native-chat/agent-session-journal/database/journal-host-database'
import { deleteOrcaChat } from '../../../../native-chat/chat-deletion/orca-chat-delete'
import { forgetHostNativeChats } from '../../../../workspaces/cleanup/chat-history/deleted-workspace-native-chats'
import { openTestAgentSessionDatabase } from '../../../agent-session/records/agent-session-record-store-test-harness'
import { createBoundRun } from '../../../rpc/methods/orchestration/runs/runs'
import { structuredWorkerOwesWork } from '../../terminal-authority/structured-sessions/structured-worker-custody'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import { createRun, openHideRig, type HideRig } from './ended-chat-hide.test-fixture'

const id = (n: number) => testOrcaSessionId(`7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0b${10 + n}`)
const [chat, parentChat, clearedTo] = [1, 2, 3].map(id)
const location = { workspaceId: 'repo::/a' }

let rig: HideRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.close()
  rig = undefined
})

/** A background coordinator chat (never closed) working a Dispatch and coordinating a peer Run. */
async function open() {
  const r = await openHideRig({
    records: [chat, parentChat].map((sessionId) =>
      agentSessionRecordFixture({ sessionId, location })
    ),
    sessionTabs: [chat, parentChat].map((sessionId) => ({ tabId: `tab-${sessionId}`, sessionId }))
  })
  await r.hide(chat, { background: true })
  const run = createRun(r.db, chat)
  r.db.db
    .prepare(
      `INSERT INTO peer_runs (run_id, conversation_id, peer_fingerprint, home_run_id, home_label)
       VALUES (?, 'conversation', 'peer', 'home-run', 'Peer')`
    )
    .run(run.id)
  const dispatch = r.db.createDispatchContext({
    taskId: r.db.createTask({ runId: createRun(r.db, parentChat).id, spec: 'work' }).id,
    assigneeHandle: formatOrcaSessionAddress(chat),
    creator: { kind: 'system' },
    maxDepth: 5
  })
  const work = () => [
    r.db.getRun(run.id)?.coordinator_orca_session_id ?? null,
    r.db.getDispatchContextById(dispatch.id)?.status
  ]
  return { r, work }
}

function runtimeFor(r: HideRig): OrcaRuntimeService {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: delete and createBoundRun read only these.
  return {
    ensureStructuredAgentSessionHost: async () => {},
    bots: { list: () => [], update: async () => {} },
    chatTabPeople: () => [],
    getExistingOrchestrationDb: () => r.db,
    getOrchestrationDb: () => r.db,
    cancelMessageWaiters: () => {}
  } as never as OrcaRuntimeService
}

it('a delete the store refuses leaves the chat and its work; one that lands settles it', async () => {
  const opened = await open()
  rig = opened.r
  // The writer refuses the delete: its tombstone write aborts.
  const journal = new DatabaseSync(journalDomainDatabasePath(rig.dir))
  journal.exec(`CREATE TRIGGER refuse BEFORE INSERT ON agent_session_store_meta
    WHEN NEW.key LIKE 'chat.deleted:%' BEGIN SELECT RAISE(ABORT, 'refused'); END`)
  expect(await deleteOrcaChat(runtimeFor(rig), chat)).toEqual({
    outcome: 'refused',
    reason: 'unavailable'
  })
  expect([!!rig.store.getRecord(chat), ...opened.work()]).toEqual([true, chat, 'dispatched'])
  journal.exec('DROP TRIGGER refuse')
  expect(await deleteOrcaChat(runtimeFor(rig), chat)).toEqual({ outcome: 'deleted' })
  expect([rig.store.getRecord(chat), ...opened.work()]).toEqual([null, null, 'failed'])
  journal.close()
})

it('releases a Run bound while a delete is written, in a database that first opens then', async () => {
  const r = (await open()).r
  rig = r
  let created = false
  r.openDb = () => (created ? r.db : null)
  const journal = await openTestAgentSessionDatabase(r.dir)
  const write = journal.effects.bind(journal)
  let commit!: () => void
  vi.spyOn(journal, 'effects').mockImplementationOnce(
    (effects) => new Promise((resolve) => (commit = () => resolve(write(effects))))
  )
  const ending = deleteOrcaChat(runtimeFor(r), chat)
  await vi.waitFor(() => expect(commit).toBeDefined())
  created = true
  const run = createBoundRun(
    runtimeFor(r),
    {
      address: formatOrcaSessionAddress(chat),
      terminalHandle: null,
      paneKey: null,
      orcaSessionId: chat
    },
    'from',
    'late'
  )
  commit()
  await ending
  expect([r.store.getRecord(chat), r.db.getRun(run.id)?.coordinator_orca_session_id]).toEqual([
    null,
    null
  ])
})

it("deleting a /clear successor settles the Dispatch addressed to its lineage's root", async () => {
  const r = await openHideRig({
    records: [
      agentSessionRecordFixture({
        sessionId: chat,
        location,
        conversationCommand: {
          command: 'clear',
          phase: 'committed',
          state: 'completed',
          replacementSessionId: clearedTo,
          operationId: 'clear',
          callerKey: 'test'
        }
      }),
      ...[clearedTo, parentChat].map((sessionId) =>
        agentSessionRecordFixture({ sessionId, location })
      )
    ],
    sessionTabs: []
  })
  rig = r
  r.host.deps.hasOpenDispatch = (record) => structuredWorkerOwesWork(r.db, record)
  const run = createRun(r.db, chat)
  const dispatch = r.db.createDispatchContext({
    taskId: r.db.createTask({ runId: createRun(r.db, parentChat).id, spec: 'work' }).id,
    assigneeHandle: formatOrcaSessionAddress(chat),
    creator: { kind: 'system' },
    maxDepth: 5
  })
  expect(await deleteOrcaChat(runtimeFor(r), clearedTo)).toEqual({ outcome: 'deleted' })
  expect([
    r.store.getRecord(chat),
    r.store.getRecord(clearedTo),
    r.db.getRun(run.id)?.coordinator_orca_session_id,
    r.db.getDispatchContextById(dispatch.id)?.status
  ]).toEqual([null, null, null, 'failed'])
})

it('a sweep whose cleanup throws after its commit still counts the removed chat without touching orchestration', async () => {
  const { r, work } = await open()
  rig = r
  const openDb = vi.fn(() => r.db)
  r.openDb = openDb
  const result = await forgetHostNativeChats([r.store.getRecord(chat)!], async () => true, {
    started: () => {},
    settled: () => {
      throw new Error('observer')
    }
  })
  expect([
    result.deleted,
    result.failed,
    r.store.getRecord(chat),
    openDb.mock.calls.length,
    ...work()
  ]).toEqual([1, 0, null, 0, chat, 'dispatched'])
})
