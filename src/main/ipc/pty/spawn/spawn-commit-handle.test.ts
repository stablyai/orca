import { copyFileSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import type * as fsPromises from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { afterEach, expect, it, vi } from 'vitest'
import { agentHookServer } from '../../../agent-hooks/server/agent-hook-server'
import {
  buildBody,
  PANE as HOOK_PANE,
  postHookEvent
} from '../../../agent-hooks/server/testing/server.test-fixtures'
import { installClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-installed-router'
import type { ClaudeProfileRouter } from '../../../claude-accounts/profiles/routing/claude-profile-router'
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

const statGate = vi.hoisted(
  (): {
    beforeJsonlStat: ((path: string) => Promise<void> | void) | null
    afterJsonlStat: ((path: string) => void) | null
  } => ({
    beforeJsonlStat: null,
    afterJsonlStat: null
  })
)

vi.mock('node:fs/promises', async (importOriginal) => {
  const real = await importOriginal<typeof fsPromises>()
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: wrapper preserves fs.promises.stat overloads while gating only bigint .jsonl stats.
  const stat = (async (path: Parameters<typeof real.stat>[0], options?: { bigint?: boolean }) => {
    const isJsonlBigInt = String(path).endsWith('.jsonl') && options?.bigint === true
    if (isJsonlBigInt && statGate.beforeJsonlStat) {
      await statGate.beforeJsonlStat(String(path))
    }
    try {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: passes through original stat options.
      return await real.stat(path, options as Parameters<typeof real.stat>[1])
    } finally {
      if (isJsonlBigInt && statGate.afterJsonlStat) {
        statGate.afterJsonlStat(String(path))
      }
    }
  }) as typeof real.stat
  return { ...real, stat, default: { ...real, stat } }
})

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

it('updates a Claude resume row only when the target folder links the same file and the terminal stays live', async () => {
  const root = mkdtempSync(join(tmpdir(), 'orca-spawn-claude-transcript-'))
  temporaryDirectories.push(root)
  const sessionId = '11111111-1111-4111-8111-111111111112'
  const home = (id: string) =>
    id === 'default' ? join(root, '.claude') : join(root, 'profiles', id, 'home')
  const tail = join('projects', '-repo', `${sessionId}.jsonl`)
  const transcript = (id: string) => join(home(id), tail)
  const ptyIds = ['pty-linked', 'pty-private', 'pty-replaced-old', 'pty-replaced-new']

  mkdirSync(dirname(transcript('default')), { recursive: true })
  writeFileSync(transcript('default'), '{"x":1}\n')
  for (const id of ['z', 'b']) {
    mkdirSync(home(id), { recursive: true })
    symlinkSync(join(home('default'), 'projects'), join(home(id), 'projects'), 'junction')
  }
  mkdirSync(dirname(transcript('p')), { recursive: true })
  copyFileSync(transcript('default'), transcript('p'))

  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: transcript path resolution reads only systemDefaultHome, savedAccounts, and accountHome.
  installClaudeProfileRouter({
    systemDefaultHome: () => home('default'),
    savedAccounts: () => ['z', 'b', 'p'].map((id) => ({ id })),
    accountHome: home
  } as unknown as ClaudeProfileRouter)
  await agentHookServer.start({ env: 'production', userDataPath: root })

  const rowPath = () =>
    agentHookServer.getStatusSnapshotForPane(HOOK_PANE)[0]?.providerSession?.transcriptPath
  const seedTurnOnZ = async () => {
    agentHookServer.dropStatusEntry(HOOK_PANE)
    await postHookEvent(
      agentHookServer,
      buildBody(
        { session_id: sessionId, prompt: 'hello', transcript_path: transcript('z') },
        { hookEventName: 'UserPromptSubmit' }
      )
    )
    await postHookEvent(
      agentHookServer,
      buildBody(
        {
          session_id: sessionId,
          transcript_path: transcript('z'),
          last_assistant_message: 'Done.',
          background_tasks: []
        },
        { hookEventName: 'Stop' }
      )
    )
  }
  const commitClaudeResume = (ptyId: string, incarnationId: string, targetAccount: string) =>
    commitPtySpawn({
      state: {
        deps: { runtime: undefined, sendPtySpawnedToRenderer: () => {} },
        args: {
          cols: 80,
          rows: 24,
          worktreeId: 'wt-1',
          tabId: 'tab-1',
          launchAgent: 'claude',
          resumeProviderSession: {
            key: 'session_id',
            id: sessionId,
            transcriptPath: transcript('z')
          }
        },
        result: { id: ptyId, incarnationId },
        // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a commit without a pane binding never invokes provider shutdown.
        provider: {} as IPtyProvider,
        cwd: undefined,
        metadataLeafId: null,
        pendingRegistrationPtyId: null,
        effectiveSessionAppId: undefined,
        stablePaneOwner: null,
        provisionalPtySize: undefined,
        isDaemonHostSpawn: false,
        selectedCodexHomePath: null,
        codexLaunchAccount: null,
        spawnOptions: {},
        codexSelectionTarget: { runtime: 'host' },
        codexHomeLaunchStartedAt: new Date(1),
        codexHomeLaunchStartedSequence: undefined,
        reattachedCodexHomeRoutes: new Map(),
        launchCommand: `claude --resume ${sessionId}`,
        claudeAuth: { configDir: home(targetAccount), runtime: 'host' },
        preSpawnHiddenMarkId: null
      },
      nativeWindowsConptySpawn: false,
      seedPaneKey: null,
      registration: {
        store: undefined,
        worktreeId: 'wt-1',
        shellOverride: undefined,
        rendererLaunchAuthority: null,
        launchedAgent: 'claude',
        freshSpawn: true
      },
      preAllocatedHandle: null,
      paneKey: HOOK_PANE,
      resumeArgvDropped: false,
      codexLaunchEnv: undefined,
      initiallyHidden: false,
      hiddenDelivery: 'runtime-owned',
      response: { id: ptyId }
    })

  try {
    // 1. Linked folder corrects the row asynchronously without delaying commit.
    await seedTurnOnZ()
    await commitClaudeResume('pty-linked', 'inc-linked', 'b')
    expect(rowPath()).toBe(transcript('z'))
    await vi.waitFor(() => {
      expect(rowPath()).toBe(transcript('b'))
    })
    clearProviderPtyState('pty-linked', { exitProven: true })

    // 2. Private projects folder with its own copy fails sameFile and keeps Z.
    await seedTurnOnZ()
    let privateChecks = 0
    const privateDone = Promise.withResolvers<void>()
    statGate.afterJsonlStat = () => {
      privateChecks += 1
      if (privateChecks === 2) {
        privateDone.resolve()
      }
    }
    await commitClaudeResume('pty-private', 'inc-private', 'p')
    await privateDone.promise
    await new Promise((resolve) => setImmediate(resolve))
    expect(rowPath()).toBe(transcript('z'))
    statGate.afterJsonlStat = null
    clearProviderPtyState('pty-private', { exitProven: true })

    // 3. Terminal replaced while the check is held leaves the new terminal's row untouched.
    await seedTurnOnZ()
    const entered = Promise.withResolvers<void>()
    const release = Promise.withResolvers<void>()
    const finished = Promise.withResolvers<void>()
    let beforeChecks = 0
    let afterChecks = 0
    statGate.beforeJsonlStat = async () => {
      beforeChecks += 1
      if (beforeChecks === 1) {
        entered.resolve()
        await release.promise
      }
    }
    statGate.afterJsonlStat = () => {
      afterChecks += 1
      if (afterChecks === 2) {
        finished.resolve()
      }
    }
    await commitClaudeResume('pty-replaced-old', 'inc-1', 'b')
    await entered.promise
    clearProviderPtyState('pty-replaced-old', { exitProven: true })
    await commitClaudeResume('pty-replaced-new', 'inc-2', 'z')
    release.resolve()
    await finished.promise
    await new Promise((resolve) => setImmediate(resolve))
    expect(rowPath()).toBe(transcript('z'))
  } finally {
    statGate.beforeJsonlStat = null
    statGate.afterJsonlStat = null
    for (const id of ptyIds) {
      clearProviderPtyState(id, { exitProven: true })
    }
    agentHookServer.stop()
    installClaudeProfileRouter(undefined)
  }
})
