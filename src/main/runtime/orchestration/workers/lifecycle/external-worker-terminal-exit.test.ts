import { rmSync } from 'node:fs'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { HOST_LOST_EXIT_CAUSE } from '#shared/terminal/pty/lifecycle/terminal-exit-cause'
import { releaseAbsentPaneOwner } from '../../../../ipc/pty/pane/absent-pane-owner'
import { bindProviderListeners } from '../../../../ipc/pty/provider/bind-listeners'
import type { PtyIpcSession } from '../../../../ipc/pty/session'
import type { IPtyProvider } from '../../../../providers/pty/provider-contract'
import { getLocalPtyProvider, setLocalPtyProvider } from '../../../../providers/pty/registry'
import {
  bindPaneFirst,
  committingSpawn
} from '../../../terminal/layout/bind-first-pane.test-fixture'
import type { OrchestrationDb } from '../../db/orchestration-db'
import {
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  LEAF_ID,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  TERMINAL_HANDLE,
  temporaryDirectories,
  WORKTREE_ID
} from '../../mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { retainTerminalResourceInTransaction } from '../../db/worker-terminal/worker-terminal-retain'

const INCARNATION = 'mailbox-incarnation'
const ENDED = `${PTY_ID}:${INCARNATION}`

let db: OrchestrationDb
let runId: string
beforeEach(() => {
  db = createDatabase('orca-external-exit-')
  runId = db.runs.createRun({
    objective: 'external exit',
    coordinatorHandle: 'term_coord',
    coordinatorPaneKey: 'tab:coord'
  }).id
})
afterEach(() => {
  db.close()
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

function worker(
  state: 'succeeded' | 'ready',
  terminalHandle: string,
  processIncarnation: string,
  ownership: 'external' | 'owned' = 'external'
): string {
  const task = db.tasks.createTask({ runId, spec: 'work' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 100,
    taskId: task.id,
    startOptions: {}
  })
  db.db
    .prepare('UPDATE worker_dispatches SET state = ? WHERE dispatch_id = ?')
    .run(state, dispatch.id)
  db.workerTerminals.createWorkerTerminalResourceStatement({
    dispatchId: dispatch.id,
    worktreeId: '/workspace',
    terminalHandle,
    paneKey: null,
    processIncarnation,
    hostScope: null,
    ownership
  })
  return dispatch.id
}

const releaseState = (dispatchId: string) =>
  db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)?.release_state

it('releases only settled external rows of the exact ended process, keeping output findable', async () => {
  const first = worker('succeeded', 'term_a', ENDED)
  const second = worker('succeeded', 'term_a', ENDED)
  const kept = {
    successor: worker('succeeded', 'term_a', 'pty-8:successor'),
    mismatchedPty: worker('succeeded', 'term_a', `pty-other:${INCARNATION}`),
    owned: worker('succeeded', 'term_b', ENDED, 'owned'),
    chat: worker('succeeded', 'structworker_chat', ENDED),
    active: worker('ready', 'term_a', ENDED)
  }
  const { runtime } = await createRuntime(db)
  await driveToLiveIdle(runtime)

  await runtime.parts.exits.onPtyExit(PTY_ID, 0, INCARNATION, { providerExitObserved: true })

  expect([first, second].map(releaseState)).toEqual(['released', 'released'])
  expect(Object.values(kept).map(releaseState)).toEqual(Array(5).fill('not_requested'))
  // Without a saved reference, worker-read refuses a released worker outright.
  expect(db.terminalArchives.getWorkerTerminalArchive(first)).toBeDefined()
  expect(db.terminalReleases.requestWorkerTerminalRelease(first)).toMatchObject({
    disposition: 'already_released'
  })
})

it('releases a settled external terminal kept open after its exact process exits', async () => {
  const dispatchId = worker('succeeded', 'term_kept', ENDED)
  const resource = db.workerTerminals.getWorkerTerminalResourceByOwner(dispatchId)!
  db.db.exec('BEGIN IMMEDIATE')
  retainTerminalResourceInTransaction(db, resource.id, dispatchId)
  db.db.exec('COMMIT')
  expect(db.workerTerminals.getWorkerTerminalResource(resource.id)).toMatchObject({
    ownership_state: 'external',
    release_state: 'retained',
    retained_reason: 'user_requested'
  })

  const { runtime } = await createRuntime(db)
  await driveToLiveIdle(runtime)
  await runtime.parts.exits.onPtyExit(PTY_ID, 0, INCARNATION, { providerExitObserved: true })

  expect(releaseState(dispatchId)).toBe('released')
  expect(db.terminalArchives.getWorkerTerminalArchive(dispatchId)?.content).toContain(
    'session_not_reported'
  )
})

it.each([
  ['sleeps', { stop: 'reversible' }],
  ['restarts with its conversation', { stop: 'replaced-resume' }],
  ['respawns in place', { options: { providerExitObserved: true, paneRespawning: true } }],
  ['loses its host', { options: { providerExitObserved: true, hostLost: true } }],
  ['ends without proof', { code: -1, options: {} }]
] as const)('keeps the row of a terminal that %s', async (_name, exit) => {
  const dispatchId = worker('succeeded', 'term_a', ENDED)
  const { runtime } = await createRuntime(db)
  await driveToLiveIdle(runtime)
  if ('stop' in exit) {
    runtime.parts.records.intentionalPtyStops.mark(PTY_ID, exit.stop, INCARNATION)
  }

  await runtime.parts.exits.onPtyExit(
    PTY_ID,
    'code' in exit ? exit.code : 0,
    INCARNATION,
    'options' in exit ? exit.options : { providerExitObserved: true }
  )

  expect(releaseState(dispatchId)).toBe('not_requested')
})

const SESSION = { key: 'session_id' as const, id: 'worker-thread' }

/** An open worker in the harness pane, resting in a conversation its host can resume. */
function openWorker(): string {
  const task = db.tasks.createTask({ runId, spec: 'work' })
  const { dispatch } = db.workerStarts.createStartingWorkerDispatch({
    creator: { kind: 'system' },
    maxDepth: 100,
    taskId: task.id,
    startOptions: { topology: 'current', agent: 'codex' }
  })
  db.workerAuthority.prepareStartingWorkerAuthority({
    dispatchId: dispatch.id,
    handle: TERMINAL_HANDLE,
    paneKey: PANE_KEY,
    processIncarnation: ENDED,
    worktreeId: WORKTREE_ID,
    setupState: 'not_applicable',
    effects: [],
    terminalOwnership: 'created'
  })
  db.workerDispatches.markWorkerDispatchReady(dispatch.id)
  db.db
    .prepare('UPDATE worker_terminal_resources SET resume_session = ? WHERE owner_dispatch_id = ?')
    .run(
      JSON.stringify({ agent: 'codex', providerSession: SESSION, connectionId: null }),
      dispatch.id
    )
  db.db
    .prepare(
      "INSERT INTO worker_presence (dispatch_id, presence, generation) VALUES (?, 'resting', 1)"
    )
    .run(dispatch.id)
  return dispatch.id
}

/** The runtime over a terminal host that can crash; records every start it is asked for. */
async function runtimeOverCrashingHost(savedSession = SESSION) {
  const { runtime } = await createRuntime(db)
  await driveToLiveIdle(runtime)
  const store = runtime.parts.host.store!
  const settings = { ...store.getSettings(), nativeChatResumeWorkOnRestart: true }
  store.getSettings = () => settings
  const session = store.getWorkspaceSession('local')
  store.parts.sessionSnapshots.setWorkspaceSession(
    {
      ...session,
      sleepingAgentSessionsByPaneKey: {
        [PANE_KEY]: {
          paneKey: PANE_KEY,
          tabId: TAB_ID,
          worktreeId: WORKTREE_ID,
          agent: 'codex',
          providerSession: savedSession,
          prompt: '',
          state: 'done',
          origin: 'live',
          capturedAt: 1,
          updatedAt: 1
        }
      }
    },
    'local'
  )
  const starts: unknown[] = []
  runtime.parts.ptyHost.ptyController!.spawn = committingSpawn(runtime, async (args) => {
    starts.push([args.tabId, args.leafId, args.resumeProviderSession])
    return {
      id: `pty-reopened-${starts.length}`,
      incarnationId: `reopened-${starts.length}`,
      resumeProviderSession: args.resumeProviderSession
    }
  })
  let reportExit: Parameters<IPtyProvider['onExit']>[0] = () => {}
  const host: Pick<IPtyProvider, 'onData' | 'onExit'> = {
    onData: () => () => {},
    onExit: (listener) => {
      reportExit = listener
      return () => {}
    }
  }
  const previous = getLocalPtyProvider()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the binding subscribes to these two events only.
  setLocalPtyProvider(host as IPtyProvider)
  const listening: Pick<
    PtyIpcSession,
    'runtime' | 'consumeSyntheticKillExit' | 'sendPtyExitToRenderer'
  > = { runtime, consumeSyntheticKillExit: () => false, sendPtyExitToRenderer: () => {} }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the exit path reads these three members only.
  bindProviderListeners(listening as PtyIpcSession)
  setLocalPtyProvider(previous)
  const crashHost = async (id: string, incarnationId: string): Promise<void> => {
    reportExit({ id, code: -1, incarnationId, cause: HOST_LOST_EXIT_CAUSE, hostLost: true })
    await new Promise((resolve) => setImmediate(resolve))
  }
  return { runtime, starts, crashHost }
}

it('reopens a worker in its own pane and conversation once when its terminal host crashes', async () => {
  const dispatchId = openWorker()
  const { runtime, starts, crashHost } = await runtimeOverCrashingHost()

  await crashHost(PTY_ID, INCARNATION)

  expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('dispatched')
  await vi.waitFor(() => expect(starts).toEqual([[TAB_ID, LEAF_ID, SESSION]]))
  await vi.waitFor(() => {
    runtime.restartResume.observePaneAgents([{ paneKey: PANE_KEY, sessionId: SESSION.id }])
    expect(db.dispatches.getDispatchContextById(dispatchId)?.process_incarnation).toBe(
      'pty-reopened-1:reopened-1'
    )
  })

  // A host that crashes again must not start the agent in a loop.
  await crashHost('pty-reopened-1', 'reopened-1')
  expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('failed')
  expect(starts).toHaveLength(1)
})

it('starts a worker pane once when its terminal host crashes again before the agent is back', async () => {
  openWorker()
  const { starts, crashHost } = await runtimeOverCrashingHost()

  await crashHost(PTY_ID, INCARNATION)
  await vi.waitFor(() => expect(starts).toHaveLength(1))
  await new Promise((resolve) => setImmediate(resolve))
  await crashHost('pty-reopened-1', 'reopened-1')

  expect(starts).toHaveLength(1)
})

it('leaves the pane startable when a crashed worker cannot resume its saved conversation', async () => {
  const dispatchId = openWorker()
  const { runtime, starts, crashHost } = await runtimeOverCrashingHost({
    ...SESSION,
    id: 'another-thread'
  })
  const { restoredPanes, records } = runtime.parts
  const pane = { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_ID }
  const ensureStarted = restoredPanes.ensureRestoredPaneStarted.bind(restoredPanes)
  const viewStart = Promise.withResolvers<Awaited<ReturnType<typeof ensureStarted>>>()
  const afterWorkerStart: unknown[] = []
  vi.spyOn(restoredPanes, 'ensureRestoredPaneStarted').mockImplementationOnce((...start) => {
    const workerStart = ensureStarted(...start)
    void workerStart.catch(() => {
      afterWorkerStart.push(starts.length, records.paneStarts.startStatuses.peek(PANE_KEY))
    })
    ensureStarted(pane, { byLayoutCommand: true }).then(viewStart.resolve, viewStart.reject)
    return workerStart
  })

  await crashHost(PTY_ID, INCARNATION)

  await expect(viewStart.promise).resolves.toMatchObject({ id: 'pty-reopened-1' })
  expect(afterWorkerStart).toEqual([0, null])
  expect(db.dispatches.getDispatchContextById(dispatchId)?.status).toBe('failed')
  expect(starts).toHaveLength(1)
})

it.each([
  ['Orca restarted', { seen: false, incarnationId: undefined }],
  ['Your terminal was restarted', { seen: true, incarnationId: undefined }],
  ['Orca restarted', { seen: false, incarnationId: INCARNATION }],
  ['Your terminal was restarted', { seen: true, incarnationId: INCARNATION }]
])(
  'tells a worker "%s" when a restarted Orca finds its terminal gone: %o',
  async (told, { seen, incarnationId }) => {
    const dispatchId = openWorker()
    db.db
      .prepare("UPDATE worker_presence SET presence = 'working' WHERE dispatch_id = ?")
      .run(dispatchId)
    const before = (await createRuntime(db)).runtime
    const { runtime } = await createRuntime(db, { restartOf: before })
    const { host, ptyHost, records, registry } = runtime.parts
    const settings = { ...host.store!.getSettings(), nativeChatResumeWorkOnRestart: true }
    host.store!.getSettings = () => settings
    records.registerPreAllocatedHandleForPty(PTY_ID, TERMINAL_HANDLE)
    bindPaneFirst(runtime, {
      worktreeId: WORKTREE_ID,
      tabId: TAB_ID,
      leafId: LEAF_ID,
      ptyId: PTY_ID
    })
    registry.recordPtyWorktree(PTY_ID, WORKTREE_ID)
    if (seen) {
      ptyHost.ptyController!.listProcesses = async () => [
        { id: PTY_ID, cwd: '/workspace', title: '', ...(incarnationId ? { incarnationId } : {}) }
      ]
      await registry.refreshPtyWorktreeRecordsFromController([])
    }
    const deps = runtime.restartResume['deps']
    const sendPrompt = vi.spyOn(deps, 'sendPrompt').mockResolvedValue(true)
    vi.spyOn(deps, 'waitForAgentReady').mockResolvedValue(true)
    vi.spyOn(deps, 'handleForPane').mockReturnValue('term_new')
    vi.spyOn(deps, 'terminalAuthority').mockReturnValue({
      paneKey: PANE_KEY,
      processIncarnation: 'pty-new:new'
    })

    await releaseAbsentPaneOwner(
      { runtime },
      { tabId: TAB_ID, leafId: LEAF_ID, ptyId: PTY_ID, incarnationId }
    )
    runtime.restartResume.observePaneAgents([{ paneKey: PANE_KEY, sessionId: SESSION.id }])

    await vi.waitFor(() => expect(sendPrompt).toHaveBeenCalledOnce())
    expect(sendPrompt.mock.calls[0][1].split(',')[0]).toBe(told)
  }
)
