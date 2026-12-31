import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import { createOrcaSessionId } from '#shared/agent-session/identity/orca-session-address'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { readWorkerDock } from '../../orchestration/dock/worker-dock-read'
import {
  createRuntime,
  PTY_ID,
  TERMINAL_HANDLE,
  temporaryDirectories,
  WORKTREE_ID
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { MAILBOX_REPO } from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-layout-store.test-fixture'
import { failWorkerStartWithReceipt } from '../../rpc/methods/orchestration/worker/start/worker-start-receipt'
import { seedReadyWorker } from './worker-in-place-replacement.test-fixture'

vi.mock('electron', () => ({
  app: { getPath: vi.fn(() => tmpdir()), isPackaged: false },
  BrowserWindow: { fromId: vi.fn(() => null) },
  ipcMain: { on: vi.fn(), removeListener: vi.fn() },
  webContents: { fromId: vi.fn(() => null) }
}))

// The stop mark these tests set by hand is the one killPtyFromRuntimeController makes (ipc/pty/runtime/kill.ts).
// Only a close someone asked for is operator_close; a stop Orca makes for a fault or cleanup is not.
afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

const session = createOrcaSessionId(() => '22222222-2222-4222-8222-222222222222')

function seen(db: OrchestrationDb, id: string) {
  const dispatch = db.dispatches.getDispatchContextById(id)
  return {
    status: dispatch?.status,
    reason: dispatch?.termination_reason,
    dock: readWorkerDock(db, {
      party: `orca_session_id:${session}`,
      direction: 'around',
      currentOnly: true
    }).rows.map((row) => row.state)
  }
}

function expectShownFailure(db: OrchestrationDb, id: string) {
  expect(seen(db, id)).toEqual({ status: 'failed', reason: 'exited', dock: ['failed'] })
}

async function createWorkerRuntime() {
  const db = new OrchestrationDb(':memory:')
  onTestFinished(() => db.close())
  const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
  return { db, runtime }
}

async function start() {
  const { db, runtime } = await createWorkerRuntime()
  const id = seedReadyWorker(db, { presence: 'working' })
  db.db
    .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
    .run(session, id)
  return { db, runtime, id }
}

it.each(['acknowledged', 'lost reply', 'new user close', 'overlapping user close'])(
  'attributes a delayed cleanup exit to its own host and request (%s)',
  async (outcome) => {
    const { db, runtime, id } = await start()
    const ssh = 'ssh:other@@shell'
    const paired = 'remote:server@@shell'
    runtime.parts.registry.registerPty(ssh, WORKTREE_ID, 'other')
    runtime.parts.registry.registerPty(paired, WORKTREE_ID)
    const pending: string[] = []
    Object.assign(runtime.parts.ptyHost.ptyController!, {
      stopAndWait: (ptyId: string) => {
        runtime.parts.ptyHost.markPtyStopRequested(ptyId)
        pending.push(ptyId)
        if (outcome === 'overlapping user close') {
          runtime.parts.ptyHost.markPtyStopRequested(ptyId, 'operator')
        }
        if (outcome !== 'acknowledged') {
          runtime.parts.ptyHost.clearPtyStopRequest(ptyId)
          return Promise.resolve(false)
        }
        return Promise.resolve(true)
      }
    })
    Object.assign(runtime.parts.catalog, {
      listDetectedWorktreesForResolvedRepo: async () => ({ authoritative: true, worktrees: [] })
    })
    await runtime.parts.workspaceRemoval.teardownMissingManagedWorktreeTerminals(
      MAILBOX_REPO.id,
      [WORKTREE_ID],
      null
    )
    for (const ptyId of pending) {
      if (outcome === 'new user close') {
        runtime.parts.ptyHost.markPtyStopRequested(ptyId)
      }
      await runtime.parts.exits.onPtyExit(ptyId, 1, 'mailbox-incarnation', {
        cause: { kind: 'operator_close' },
        hostExitConfirmed: true
      })
    }
    expect(runtime.parts.records.ptysById.get(ssh)?.connected).toBe(true)
    expect(runtime.parts.records.ptysById.get(paired)?.connected).toBe(true)
    if (outcome === 'new user close' || outcome === 'overlapping user close') {
      expect(seen(db, id)).toEqual({ status: 'failed', reason: 'operator_close', dock: [] })
    } else {
      expectShownFailure(db, id)
    }
  }
)

it.each([
  { stop: 'closed by someone', replaced: false, reason: 'operator_close', dock: [] },
  { stop: 'replaced by Orca', replaced: true, reason: null, dock: ['failed'] }
])('settles a start whose terminal was $stop', async ({ replaced, reason, dock }) => {
  const { db, runtime } = await createWorkerRuntime()
  const run = db.runs.createRun({
    objective: 'start',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab_coord:leaf_coord'
  })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: Number.MAX_SAFE_INTEGER,
    taskId: db.tasks.createTask({ spec: 'work', runId: run.id }).id,
    startOptions: {}
  })
  db.db
    .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
    .run(session, dispatch.id)
  const failure = runtime.parts.input
    .waitForTerminal(TERMINAL_HANDLE, { condition: 'tui-idle' })
    .catch((error: unknown) => error)
  if (replaced) {
    runtime.parts.records.intentionalPtyStops.mark(PTY_ID, 'replaced', 'mailbox-incarnation')
  }
  runtime.parts.ptyHost.markPtyStopRequested(PTY_ID)
  await runtime.parts.exits.onPtyExit(PTY_ID, 1, 'mailbox-incarnation', { hostExitConfirmed: true })
  await failWorkerStartWithReceipt({
    runtime,
    structuredSession: null,
    db,
    runId: run.id,
    taskId: dispatch.task_id,
    dispatchId: dispatch.id,
    failedStage: 'agent_readiness',
    error: await failure,
    setup: {
      requested: 'not_applicable',
      effective: 'not_applicable',
      source: 'none',
      hookFound: false,
      startupPolicy: 'start-immediately',
      state: 'not_applicable'
    },
    launch: {
      requested: { agent: 'claude', model: null, effort: null },
      effective: { agent: 'claude', model: null, effort: null }
    },
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the receipt only echoes it back.
    mode: {} as never
  })
  expect(seen(db, dispatch.id)).toEqual({ status: 'failed', reason, dock })
})
