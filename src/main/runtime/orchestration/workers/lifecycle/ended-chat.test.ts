import { afterEach, expect, it, vi } from 'vitest'
import {
  formatOrcaSessionAddress,
  type OrcaSessionId
} from '../../../../../shared/agent-session/identity/orca-session-address'
import { testOrcaSessionId } from '../../../../../shared/agent-session/identity/orca-session-address-test-fixture'
import { agentSessionRecordFixture } from '../../../../native-chat/testing/agent-session-record-test-fixture'
import { openTestAgentSessionDatabase } from '../../../agent-session/records/agent-session-record-store-test-harness'
import { retireStructuredSessionTabsForWorktree } from '../../../workspaces/removal/structured-session-worktree-teardown'
import { createBoundRun } from '../../../rpc/methods/orchestration/runs/runs'
import type { OrcaRuntimeService } from '../../../orca-runtime'
import {
  createRun,
  openHideRig,
  orchestrationRows,
  type HideRig
} from './ended-chat-hide.test-fixture'
import { settleChatWork } from './ended-chat'

const id = (n: number) => testOrcaSessionId(`7b0c4c55-1f7e-4c55-9d43-1b1a8c3c0a${20 + n}`)
const [coordinator, worker, other, background, leftover] = [1, 2, 3, 4, 5].map(id)
const location = { workspaceId: 'repo::/a' }
const callerOf = (orcaSessionId: OrcaSessionId) => ({
  address: formatOrcaSessionAddress(orcaSessionId),
  terminalHandle: null,
  paneKey: null,
  orcaSessionId
})

let rig: HideRig | undefined
afterEach(async () => {
  vi.restoreAllMocks()
  await rig?.close()
  rig = undefined
})

function open(readOnly = false) {
  const chats = [coordinator, worker, other, background, leftover]
  return openHideRig({
    records: chats.map((sessionId) => agentSessionRecordFixture({ sessionId, location })),
    // The leftover was closed before: it has no tab.
    sessionTabs: chats.slice(0, 4).map((sessionId) => ({ tabId: `tab-${sessionId}`, sessionId })),
    readOnly
  })
}

function seedWork(r: HideRig) {
  const parent = createRun(r.db, coordinator)
  const task = r.db.createTask({ runId: parent.id, spec: 'work' })
  const dispatch = r.db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: formatOrcaSessionAddress(worker),
    creator: { kind: 'system' },
    maxDepth: 5
  })
  const runs = Object.fromEntries(
    [worker, background, leftover].map((s) => [s, createRun(r.db, s).id] as const)
  )
  const reports = () =>
    r.db.db
      .prepare('SELECT COUNT(*) AS n FROM messages WHERE to_handle = ?')
      .get(`run:${parent.id}`)?.n
  const coordinatorOf = (runId: string) => r.db.getRun(runId)?.coordinator_orca_session_id
  return { parent, task, dispatch, runs, reports, coordinatorOf }
}

it("settles a chat's work inside its hide, before the commit, and nothing a hide doesn't end", async () => {
  rig = await open()
  const r = rig
  const work = seedWork(r)

  // Controls: a background hide and an obsolete one settle nothing.
  await r.hide(background, { background: true })
  const obsolete = new Error('replaced')
  await expect(
    r.hide(coordinator, {
      check: () => {
        throw obsolete
      }
    })
  ).rejects.toBe(obsolete)
  expect(work.coordinatorOf(work.runs[background])).toBe(background)
  expect(work.coordinatorOf(work.parent.id)).toBe(coordinator)

  // The worker's hide is held at its journal write: its work is settled before the commit.
  const journal = await openTestAgentSessionDatabase(r.dir)
  const write = journal.effects.bind(journal)
  let commit!: () => void
  vi.spyOn(journal, 'effects').mockImplementationOnce(
    (effects) => new Promise((resolve) => (commit = () => resolve(write(effects))))
  )
  const hiding = r.hide(worker)
  await vi.waitFor(() => expect(commit).toBeDefined())
  expect(r.db.getDispatchContextById(work.dispatch.id)?.status).toBe('failed')
  expect(r.db.getTask(work.task.id)?.status).toBe('ready')
  expect(work.reports()).toBe(1)
  expect(work.coordinatorOf(work.runs[worker])).toBeNull()
  expect(r.store.isSessionTabVisible(worker)).toBe(true)
  commit()
  await hiding
  expect(r.store.isSessionTabVisible(worker)).toBe(false)

  // Workspace removal's batch hide ends the open chats in it; a chat closed before keeps its leftovers.
  await retireStructuredSessionTabsForWorktree(
    [coordinator, other, leftover].map((sessionId) => ({ sessionId, agent: 'claude' as const }))
  )
  expect(r.store.isSessionTabVisible(coordinator)).toBe(false)
  expect(work.coordinatorOf(work.parent.id)).toBeNull()
  expect(work.coordinatorOf(work.runs[leftover])).toBe(leftover)
  expect(work.reports()).toBe(1)
})

it('a failed hide commit leaves the chat open with its work settled once; a read-only journal settles nothing', async () => {
  rig = await open()
  const r = rig
  const work = seedWork(r)
  const journal = await openTestAgentSessionDatabase(r.dir)
  vi.spyOn(journal, 'effects').mockRejectedValueOnce(new Error('disk full'))

  await expect(r.hide(worker)).rejects.toThrow('disk full')
  expect(r.db.getDispatchContextById(work.dispatch.id)?.status).toBe('failed')

  await r.reopen()
  expect(r.store.isSessionTabVisible(worker)).toBe(true)
  const settled = orchestrationRows(r.db)
  await r.hide(worker)
  expect(r.store.isSessionTabVisible(worker)).toBe(false)
  expect(orchestrationRows(r.db)).toEqual(settled)
  await r.close()

  rig = await open(true)
  const readOnly = seedWork(rig)
  expect(rig.store.readOnly).toBe(true)
  await expect(rig.hide(worker)).rejects.toThrow()
  expect(rig.db.getDispatchContextById(readOnly.dispatch.id)?.status).toBe('dispatched')
  expect(readOnly.coordinatorOf(readOnly.runs[worker])).toBe(worker)
})

it('settles work a chat takes while its hide is being written, once the hide commits', async () => {
  rig = await open()
  const r = rig
  const parent = createRun(r.db, coordinator)
  const task = r.db.createTask({ runId: parent.id, spec: 'work' })
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBoundRun reads only these two.
  const runtime = {
    getOrchestrationDb: () => r.db,
    cancelMessageWaiters: () => {}
  } as never as OrcaRuntimeService
  const journal = await openTestAgentSessionDatabase(r.dir)
  const write = journal.effects.bind(journal)
  let commit!: () => void
  vi.spyOn(journal, 'effects').mockImplementationOnce(
    (effects) => new Promise((resolve) => (commit = () => resolve(write(effects))))
  )
  const hiding = r.hide(worker)
  await vi.waitFor(() => expect(commit).toBeDefined())
  // Admitted after the pre-commit settle, before the commit: a Dispatch to the chat and a Run it binds.
  const dispatch = r.db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: formatOrcaSessionAddress(worker),
    creator: { kind: 'system' },
    maxDepth: 5
  })
  const run = createBoundRun(runtime, callerOf(worker), 'from', 'late')
  commit()
  await hiding
  expect(r.store.isSessionTabVisible(worker)).toBe(false)
  expect(r.db.getDispatchContextById(dispatch.id)?.status).toBe('failed')
  expect(r.db.getRun(run.id)?.coordinator_orca_session_id).toBeNull()
})

it('settles a Run bound while the hide is written in a database that first opens then', async () => {
  rig = await open()
  const r = rig
  let created = false
  r.openDb = () => (created ? r.db : null)
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: createBoundRun reads only these two.
  const runtime = {
    getOrchestrationDb: () => ((created = true), r.db),
    cancelMessageWaiters: () => {}
  } as never as OrcaRuntimeService
  const journal = await openTestAgentSessionDatabase(r.dir)
  const write = journal.effects.bind(journal)
  let commit!: () => void
  vi.spyOn(journal, 'effects').mockImplementationOnce(
    (effects) => new Promise((resolve) => (commit = () => resolve(write(effects))))
  )
  const hiding = r.hide(worker)
  await vi.waitFor(() => expect(commit).toBeDefined())
  // The chat's first run-create creates the orchestration database during the hide's write.
  const run = createBoundRun(runtime, callerOf(worker), 'from', 'first')
  expect(r.db.getRun(run.id)?.coordinator_orca_session_id).toBe(worker)
  commit()
  await hiding
  expect(r.store.isSessionTabVisible(worker)).toBe(false)
  expect(r.db.getRun(run.id)?.coordinator_orca_session_id).toBeNull()
})

it("fails a chat worker's start still being decided when its chat is closed", async () => {
  rig = await open()
  const r = rig
  const parent = createRun(r.db, coordinator)
  const task = r.db.createTask({ runId: parent.id, spec: 'work' })
  // `worker-start --terminal <chat>`: the handover binds the chat before its brief lands.
  const { dispatch } = r.db.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 5,
    taskId: task.id,
    startOptions: {}
  })
  r.db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: formatOrcaSessionAddress(worker),
    paneKey: null,
    processIncarnation: null,
    worktreeId: 'repo::/a',
    effects: [],
    setupState: 'not_applicable',
    terminalOwnership: 'external'
  })
  expect(r.db.getWorkerDispatch(dispatch.id)?.state).toBe('starting')
  await r.hide(worker)
  expect(r.db.getDispatchContextById(dispatch.id)?.status).toBe('failed')
  expect(r.db.getWorkerDispatch(dispatch.id)?.state).toBe('failed')
})

it("settles a chat's Dispatch that names it by address alone when the chat is closed", async () => {
  rig = await open()
  const r = rig
  const task = r.db.createTask({ runId: createRun(r.db, coordinator).id, spec: 'work' })
  const dispatch = r.db.createDispatchContext({
    taskId: task.id,
    assigneeHandle: formatOrcaSessionAddress(worker),
    creator: { kind: 'system' },
    maxDepth: 5
  })
  r.db.db
    .prepare('UPDATE dispatch_contexts SET assignee_orca_session_id = NULL WHERE id = ?')
    .run(dispatch.id)
  await r.hide(worker)
  expect(r.db.getDispatchContextById(dispatch.id)?.status).toBe('failed')
})

it('a closed chat keeps its peer Run, and deleting it unbinds that Run as delete always has', async () => {
  rig = await open()
  const r = rig
  const run = createRun(r.db, coordinator)
  r.db.db
    .prepare(
      `INSERT INTO peer_runs (run_id, conversation_id, peer_fingerprint, home_run_id, home_label)
       VALUES (?, 'conversation', 'peer', 'home-run', 'Peer')`
    )
    .run(run.id)
  await r.hide(coordinator)
  expect(r.db.getRun(run.id)?.coordinator_orca_session_id).toBe(coordinator)
  settleChatWork(r.db, 'epoch', [coordinator], 'deleted', r.deps)
  expect(r.db.getRun(run.id)?.coordinator_orca_session_id).toBeNull()
})
