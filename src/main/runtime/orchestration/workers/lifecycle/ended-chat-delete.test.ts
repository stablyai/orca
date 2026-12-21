// Delete and the deleted-workspace sweep settle a chat's work only once their store commit lands.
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
// Later than any sweep's idle cutoff.
const USED_LATER = 8_000_000_000_000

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

const sweep = (r: HideRig) => forgetHostNativeChats([r.store.getRecord(chat)!], async () => true)

it('a delete or sweep the store refuses leaves the chat and its work; one that lands settles it', async () => {
  let opened = await open()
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
  await rig.close()

  opened = await open()
  rig = opened.r
  // The writer refuses the sweep: the journal shows the chat used just now.
  const recent = new DatabaseSync(journalDomainDatabasePath(rig.dir))
  const use = recent.prepare(`INSERT OR REPLACE INTO journal_chat_state
    (session_id, workspace_id, epoch, last_activity_at) VALUES (?, ?, 'current', ?)`)
  use.run(chat, location.workspaceId, USED_LATER)
  expect(await sweep(rig)).toMatchObject({ deleted: 0, failed: 0 })
  expect([!!rig.store.getRecord(chat), ...opened.work()]).toEqual([true, chat, 'dispatched'])
  use.run(chat, location.workspaceId, 0)
  recent.close()
  expect(await sweep(rig)).toMatchObject({ deleted: 1 })
  // A sweep reports no Dispatch; it only releases the chat's Runs.
  expect([rig.store.getRecord(chat), ...opened.work()]).toEqual([null, null, 'dispatched'])
})

it('releases a Run bound while a delete or sweep is written, in a database that first opens then', async () => {
  for (const end of [
    (r: HideRig) => deleteOrcaChat(runtimeFor(r), chat),
    (r: HideRig) => sweep(r)
  ]) {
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
    const ending = end(r)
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
    vi.restoreAllMocks()
    await r.close()
    rig = undefined
  }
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

it('a sweep whose cleanup throws after its commit still counts and settles the removed chat', async () => {
  const { r, work } = await open()
  rig = r
  const result = await forgetHostNativeChats([r.store.getRecord(chat)!], async () => true, {
    started: () => {},
    settled: () => {
      throw new Error('observer')
    }
  })
  expect([result.deleted, result.failed, r.store.getRecord(chat), work()[0]]).toEqual([
    1,
    0,
    null,
    null
  ])
})

it("a sweep unbinds a bounded group of chats' Runs per turn and resolves once all are unbound", async () => {
  const chats = Array.from({ length: 50 }, (_, n) => id(n + 4))
  rig = await openHideRig({
    records: chats.map((sessionId) => agentSessionRecordFixture({ sessionId, location })),
    sessionTabs: []
  })
  const runs = chats.map((sessionId) => createRun(rig!.db, sessionId).id)
  const unbound = () => runs.filter((run) => !rig!.db.getRun(run)?.coordinator_orca_session_id)
  const settled = rig.host.deps.onChatsEnding!(chats, 'forgotten')!(chats)
  let done = false
  void Promise.resolve(settled).then(() => (done = true))
  let [last, most] = [unbound().length, unbound().length]
  while (!done) {
    await new Promise((resolve) => setTimeout(resolve, 0))
    most = Math.max(most, unbound().length - last)
    last = unbound().length
  }
  expect(most).toBeLessThanOrEqual(20)
  expect(unbound()).toHaveLength(chats.length)
})
