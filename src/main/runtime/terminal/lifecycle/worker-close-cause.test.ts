import { rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { afterEach, expect, it, vi } from 'vitest'
import { createOrcaSessionId } from '../../../../shared/agent-session/identity/orca-session-address'
import { OrchestrationDb } from '../../orchestration/db/orchestration-db'
import { readWorkerDock } from '../../orchestration/dock/worker-dock-read'
import {
  mintStructuredWorkerHandle,
  mintStructuredWorkerPaneKey,
  structuredWorkerProcessIncarnation
} from '../../orchestration/terminal-authority/structured-sessions/structured-worker-identity'
import {
  reportChatWorkerClosedByUser,
  reportChatWorkerProviderDeath
} from '../../orchestration/workers/turn-stops/chat-worker-provider-death'
import { IN_PLACE_RESTART_RESUME_WAIT_MS } from '../../orchestration/workers/restart-resume/terminal-worker-restart-resume'
import {
  createRuntime,
  LEAF_ID,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  temporaryDirectories,
  WORKTREE_ID
} from '../../orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { stopAgentPaneWithOptionalCodexAccountPrep } from '../../../ipc/pty/host-env/codex-restart-runtime'
import { seedReadyWorker, SESSION_ID } from './worker-in-place-replacement.test-fixture'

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
  const dispatch = db.getDispatchContextById(id)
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
  expect(seen(db, id)).toMatchObject({ status: 'failed', dock: ['failed'] })
  expect(seen(db, id).reason).not.toBe('operator_close')
}

async function start() {
  const db = new OrchestrationDb(':memory:')
  const { runtime } = await createRuntime(db, { launchAgent: 'claude' })
  const id = seedReadyWorker(db, { presence: 'working' })
  db.db
    .prepare('UPDATE dispatch_contexts SET creator_orca_session_id = ? WHERE id = ?')
    .run(session, id)
  return { db, runtime, id }
}

it('shows the failure when a restart replacement fails to start', async () => {
  const { db, runtime, id } = await start()
  vi.mocked(runtime['ptyController']!.kill).mockReturnValue(true)
  runtime['layoutCommandRun']({
    type: 'restartPane',
    workspace: WORKTREE_ID,
    tabId: TAB_ID,
    paneKey: PANE_KEY
  })?.stopBeforeWrite?.([PTY_ID])
  runtime.markPtyStopRequested(PTY_ID)
  await runtime.onPtyExit(PTY_ID, 1, 'mailbox-incarnation', { hostExitConfirmed: true })
  Object.assign(runtime, {
    createRuntimeOwnedMobileSessionTerminal: vi.fn(async () => {
      throw new Error('spawn_failed')
    })
  })
  await runtime['startLayoutCommandPane'](
    { type: 'restartPane', workspace: WORKTREE_ID, tabId: TAB_ID, paneKey: PANE_KEY },
    { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_ID }
  ).catch(() => null)
  expectShownFailure(db, id)
})

it('shows the failure when an in-place replacement agent never comes up', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { db, runtime, id } = await start()
  const settle = runtime.intentionalPtyStops.mark(PTY_ID, 'replaced-resume', 'mailbox-incarnation')
  runtime.markPtyStopRequested(PTY_ID)
  await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { hostExitConfirmed: true })
  settle(true)
  await vi.advanceTimersByTimeAsync(IN_PLACE_RESTART_RESUME_WAIT_MS)
  expectShownFailure(db, id)
})

/** The stop the account switch and the MCP list restart share, with the exit it causes. */
async function stopForRestart(
  runtime: Awaited<ReturnType<typeof start>>['runtime'],
  worker?: Parameters<typeof stopAgentPaneWithOptionalCodexAccountPrep>[0]['worker']
) {
  const controller = runtime['ptyController']!
  const pty = runtime['ptysById'].get(PTY_ID)!
  const stop = await stopAgentPaneWithOptionalCodexAccountPrep({
    ptyController: Object.assign(Object.create(controller), {
      claimStablePaneCreate: () => () => {},
      stopAndWait: async (ptyId: string) => {
        runtime.markPtyStopRequested(ptyId)
        await runtime.onPtyExit(ptyId, 1, 'mailbox-incarnation', { hostExitConfirmed: true })
        return true
      }
    }),
    useCodexAccountPrep: false,
    intentionalPtyStops: runtime.intentionalPtyStops,
    pty,
    tabId: TAB_ID,
    leafId: LEAF_ID,
    paneKey: PANE_KEY,
    providerSession: { key: 'session_id', id: SESSION_ID },
    command: undefined,
    worker,
    checkBeforeStop: () => null
  })
  stop.release()
  expect(stop).toMatchObject({ ok: true, stopped: true })
}

it('shows the failure when an account switch stops a worker and starts no replacement', async () => {
  const { db, runtime, id } = await start()
  const worker = runtime['capturePaneRestartWorker']({
    pty: runtime['ptysById'].get(PTY_ID)!,
    paneKey: PANE_KEY,
    agent: 'claude',
    session: { key: 'session_id', id: SESSION_ID }
  })
  expect(worker.dispatchId).toBe(id)
  await stopForRestart(runtime, worker)
  expect(seen(db, id).status).toBe('dispatched')
  worker.finish(true)
  expectShownFailure(db, id)
})

it('shows the failure when an MCP list restart never brings the agent back', async () => {
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  const { db, runtime, id } = await start()
  await stopForRestart(runtime)
  expect(seen(db, id).status).toBe('dispatched')
  await vi.advanceTimersByTimeAsync(IN_PLACE_RESTART_RESUME_WAIT_MS)
  expectShownFailure(db, id)
})

it('shows the failure when a restart has no conversation to resume', async () => {
  const { db, runtime, id } = await start()
  db.db
    .prepare(
      'UPDATE worker_terminal_resources SET resume_session = NULL WHERE owner_dispatch_id = ?'
    )
    .run(id)
  const settle = runtime.intentionalPtyStops.mark(PTY_ID, 'replaced', 'mailbox-incarnation')
  runtime.markPtyStopRequested(PTY_ID)
  await runtime.onPtyExit(PTY_ID, 1, 'mailbox-incarnation', { hostExitConfirmed: true })
  settle(true)
  expectShownFailure(db, id)
})

it('keeps a worker whose terminal someone closed out of the dock', async () => {
  const { db, runtime, id } = await start()
  runtime.markPtyStopRequested(PTY_ID)
  await runtime.onPtyExit(PTY_ID, 1, 'mailbox-incarnation', { hostExitConfirmed: true })
  expect(seen(db, id)).toEqual({ status: 'failed', reason: 'operator_close', dock: [] })
})

it('shows the failure of a worker that died on its own', async () => {
  const { db, runtime, id } = await start()
  await runtime.onPtyExit(PTY_ID, 1, 'mailbox-incarnation', {
    cause: { kind: 'exited', exitCode: 1 },
    providerExitObserved: true
  })
  expectShownFailure(db, id)
})

it('keeps a chat worker out of the dock when someone closes it after its provider died', async () => {
  const chat = createOrcaSessionId(() => '44444444-4444-4444-8444-444444444444')
  const db = new OrchestrationDb(':memory:')
  const run = db.createRun({
    objective: 'work',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: 'tab-0:33333333-3333-4333-8333-333333333333'
  })
  const { dispatch } = db.createStartingWorkerDispatch({
    creator: { kind: 'session', orcaSessionId: session },
    maxDepth: 10,
    taskId: db.createTask({ runId: run.id, spec: 'x' }).id,
    startOptions: {}
  })
  const handle = mintStructuredWorkerHandle()
  db.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle,
    paneKey: mintStructuredWorkerPaneKey(chat),
    processIncarnation: structuredWorkerProcessIncarnation(chat),
    hostScope: JSON.stringify({ kind: 'local', hostId: 'local' }),
    worktreeId: 'repo::/w',
    terminalOwnership: 'created',
    effects: [],
    setupState: 'not_applicable'
  })
  db.markWorkerDispatchReady(dispatch.id)
  const deps = { getDb: () => db, notify: vi.fn(), isWaitingForMail: () => false }
  reportChatWorkerProviderDeath({ sessionId: chat, fence: 1, reason: 'provider crashed' }, deps)
  expect(seen(db, dispatch.id).status).toBe('dispatched')
  reportChatWorkerClosedByUser({ sessionId: chat, fence: 1 }, 'runtime', deps)
  expect(seen(db, dispatch.id)).toEqual({ status: 'failed', reason: 'operator_close', dock: [] })
})
