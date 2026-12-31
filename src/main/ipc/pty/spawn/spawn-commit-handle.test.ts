import { rmSync } from 'node:fs'
import { afterEach, expect, it } from 'vitest'
import {
  LEAF_B,
  setupMainOwnedWorkspace,
  WORKTREE_ID
} from '../../../runtime/terminal/layout/main-owned-workspace-runtime-fixture'
import {
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  LEAF_ID,
  PANE_KEY,
  PTY_ID as WORKER_PTY_ID,
  TAB_ID as WORKER_TAB_ID,
  temporaryDirectories,
  WORKTREE_ID as WORKER_WORKTREE_ID
} from '../../../runtime/orchestration/mailbox/terminal-pointer/orchestration-mailbox-notification-test-harness'
import { storeOf } from '../../../runtime/terminal/layout/bind-first-pane.test-fixture'
import type { OrcaRuntimeService } from '../../../runtime/orca-runtime'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { Store } from '../../../persistence/loading-store/store'
import type { IPtyProvider } from '../../../providers/pty/provider-contract'
import { clearProviderPtyState } from '../provider/state-cleanup'
import { commitPtySpawn } from './spawn-commit-assembly'

const TAB_ID = 'tab-new'
const PTY_ID = 'pty-new'
const INCARNATION = 'incarnation-new'
const HANDLE = 'term_33333333-3333-4333-8333-333333333333'

it('lists a new terminal under its own handle while its pane binding is still saving', async () => {
  const { runtime, bindPane, session, setSession } = await setupMainOwnedWorkspace()
  const [firstTab] = session().tabsByWorktree[WORKTREE_ID]!
  setSession({
    ...session(),
    tabsByWorktree: { [WORKTREE_ID]: [firstTab!, { ...firstTab!, id: TAB_ID, ptyId: null }] },
    terminalLayoutsByTabId: {
      ...session().terminalLayoutsByTabId,
      [TAB_ID]: {
        root: { type: 'leaf', leafId: LEAF_B },
        activeLeafId: LEAF_B,
        expandedLeafId: null
      }
    }
  })
  const listedHandle = async (): Promise<unknown> => {
    const { tabs } = await runtime.parts.tabs.listMobileSessionTabs(`id:${WORKTREE_ID}`)
    const tab = tabs.find((row) => row.type === 'terminal' && row.parentTabId === TAB_ID)
    return tab?.type === 'terminal' ? tab.terminal : undefined
  }
  let listedDuringSave: unknown
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a commit with a pane binding reads the session and saves the binding, nothing else.
  const store = {
    getWorkspaceSession: session,
    parts: {
      ptyBindings: {
        persistPtyBinding: async () => {
          bindPane(TAB_ID, LEAF_B, PTY_ID)
          listedDuringSave = await listedHandle()
          return true
        }
      }
    }
  } as unknown as Store
  try {
    runtime.parts.ptyHost.setPtyController({
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null,
      listProcesses: async () => [{ id: PTY_ID, cwd: '/workspace', title: 'shell' }]
    })
    runtime.parts.registry.onPtySpawned(PTY_ID)
    await commit(runtime, { tabId: TAB_ID, leafId: LEAF_B, worktreeId: WORKTREE_ID }, HANDLE, store)

    expect(listedDuringSave).toEqual(HANDLE)
    expect(await listedHandle()).toEqual(HANDLE)
  } finally {
    clearProviderPtyState(PTY_ID, { exitProven: true })
    await runtime.parts.exits.onPtyExit(PTY_ID, 0)
  }
})

const WORKER_PANE = { tabId: WORKER_TAB_ID, leafId: LEAF_ID, worktreeId: WORKER_WORKTREE_ID }

afterEach(() => {
  for (const directory of temporaryDirectories.splice(0)) {
    rmSync(directory, { recursive: true, force: true })
  }
})

/** An agent asleep in its pane, which keeps its handle, with work dispatched to it since. */
async function sleepingWorker() {
  const db = createDatabase('orca-spawn-commit-handle-')
  const rows: AgentStatusIpcPayload[] = []
  const { runtime } = await createRuntime(db, { getAgentStatusSnapshotForPane: () => rows })
  await driveToLiveIdle(runtime)
  const handle = runtime.parts.records.getTerminalHandleForPaneKey(PANE_KEY)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slept-pane paths read only paneKey, receivedAt and paneSleep.
  rows.push({
    paneKey: PANE_KEY,
    receivedAt: 1,
    paneSleep: { ptyId: WORKER_PTY_ID }
  } as AgentStatusIpcPayload)
  const settleStop = runtime.parts.records.intentionalPtyStops.mark(
    WORKER_PTY_ID,
    'reversible',
    'mailbox-incarnation'
  )
  await runtime.parts.exits.onPtyExit(WORKER_PTY_ID, 0, 'mailbox-incarnation', {
    providerExitObserved: true
  })
  settleStop(true)
  const sessions = storeOf(runtime)!
  const session = sessions.getWorkspaceSession('local')
  sessions.parts.sessionSnapshots.setWorkspaceSession(
    {
      ...session,
      sleepingAgentSessionsByPaneKey: {
        [PANE_KEY]: {
          paneKey: PANE_KEY,
          tabId: WORKER_TAB_ID,
          worktreeId: WORKER_WORKTREE_ID,
          agent: 'codex',
          origin: 'worktree-sleep',
          state: 'done',
          prompt: '',
          providerSession: { key: 'session_id', id: 'slept-session' },
          capturedAt: 1,
          updatedAt: 1,
          terminalHandle: handle
        }
      }
    },
    'local'
  )
  await new Promise((resolve) => setImmediate(resolve))
  const run = db.runs.createRun({
    objective: 'build',
    coordinatorHandle: 'term_coordinator',
    coordinatorPaneKey: null
  })
  const task = db.tasks.createTask({ runId: run.id, spec: 'build' })
  const dispatch = db.dispatches.createDispatchContext({
    taskId: task.id,
    assigneeHandle: handle,
    assigneePaneKey: PANE_KEY,
    creator: { kind: 'system' },
    maxDepth: 10
  })
  return {
    runtime,
    handle,
    dispatchStatus: () => db.dispatches.getDispatchContextById(dispatch.id)?.status,
    close: () => db.close()
  }
}

it.each([
  ['the save fails', false],
  ['the process ends while it saves', true]
])('keeps the Dispatch of a sleeping worker whose resume never commits: %s', async (_, ends) => {
  const worker = await sleepingWorker()
  const { runtime } = worker
  const resumed = runtime.parts.resume.sleptAgents.handleForSpawn(PANE_KEY)
  expect(resumed).toBe(worker.handle)
  expect(worker.dispatchStatus()).toBe('dispatched')
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a commit with a pane binding reads the session and saves the binding, nothing else.
  const store = {
    getWorkspaceSession: () => storeOf(runtime)!.getWorkspaceSession('local'),
    parts: {
      ptyBindings: {
        persistPtyBinding: async () => {
          if (ends) {
            await endProcess(runtime)
          }
          return false
        }
      }
    }
  } as unknown as Store
  runtime.parts.registry.onPtySpawned(PTY_ID)

  await expect(commit(runtime, WORKER_PANE, worker.handle, store)).rejects.toThrow()

  expect(worker.dispatchStatus()).toBe('dispatched')
  expect(runtime.parts.records.handleByPtyId.get(PTY_ID)).toBeUndefined()
  worker.close()
})

/** Stops the process as the real provider does: its exit reaches the runtime. */
function stoppingProvider(runtime: OrcaRuntimeService): IPtyProvider {
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: only a failed save calls the provider, and only to shut down.
  return {
    shutdown: async () => {
      await endProcess(runtime)
    }
  } as unknown as IPtyProvider
}

async function endProcess(runtime: OrcaRuntimeService): Promise<void> {
  await runtime.parts.exits.onPtyExit(PTY_ID, 0, INCARNATION, { providerExitObserved: true })
}

function commit(
  runtime: OrcaRuntimeService,
  pane: { tabId: string; leafId: string; worktreeId: string },
  handle: string,
  store: Store
) {
  return commitPtySpawn({
    state: {
      deps: { runtime, sendPtySpawnedToRenderer: () => {} },
      args: { cols: 80, rows: 24, worktreeId: pane.worktreeId, tabId: pane.tabId },
      result: { id: PTY_ID, incarnationId: INCARNATION },
      provider: stoppingProvider(runtime),
      cwd: undefined,
      metadataLeafId: pane.leafId,
      pendingRegistrationPtyId: null,
      effectiveSessionAppId: undefined,
      stablePaneOwner: null,
      provisionalPtySize: undefined,
      isDaemonHostSpawn: false,
      selectedCodexHomePath: null,
      codexLaunchAccount: null,
      spawnOptions: {},
      codexSelectionTarget: { runtime: 'host' },
      codexHomeLaunchStartedAt: undefined,
      codexHomeLaunchStartedSequence: undefined,
      reattachedCodexHomeRoutes: new Map(),
      launchCommand: undefined,
      preSpawnHiddenMarkId: null
    },
    nativeWindowsConptySpawn: false,
    seedPaneKey: null,
    paneBinding: {
      store,
      binding: { ...pane, ptyId: PTY_ID },
      refusal: 'terminal_pane_owner_changed',
      failureLog: 'save failed'
    },
    registration: {
      store: undefined,
      worktreeId: pane.worktreeId,
      shellOverride: undefined,
      rendererLaunchAuthority: null,
      launchedAgent: null,
      freshSpawn: false
    },
    preAllocatedHandle: handle,
    paneKey: null,
    resumeArgvDropped: false,
    codexLaunchEnv: undefined,
    initiallyHidden: false,
    hiddenDelivery: 'runtime-owned',
    response: { id: PTY_ID }
  })
}
