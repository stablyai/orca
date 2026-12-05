import { rmSync } from 'node:fs'
import { afterEach, describe, expect, it } from 'vitest'
import type { AgentStatusIpcPayload } from '../../../../../shared/agent-status/contracts/agent-status-ipc-payload'
import type { SleepingAgentSessionRecord } from '../../../../../shared/agent-session/lifecycle/agent-session-resume'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../../shared/workspace-layout/layout-owner-switch'
import {
  bindPaneFirst,
  closeTabFirst,
  committingSpawn,
  registerBoundPty
} from '../../../terminal/layout/bind-first-pane.test-fixture'
import type { RuntimePtyController } from '../../../terminal/lifecycle/runtime-pty-controller-contract'
import { storeOf } from '../../../terminal/layout/profile-session-store.test-fixture'
import type { RestoredPaneTrigger } from '../../../terminal/recovery/restored-pane-start'
import {
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  LEAF_ID,
  PANE_KEY,
  PTY_ID,
  TAB_ID,
  temporaryDirectories,
  WORKTREE_ID
} from '../terminal-pointer/orchestration-mailbox-notification-test-harness'

const WOKEN_PTY_ID = 'pty-woken'
const SIBLING_LEAF_ID = '33333333-3333-4333-8333-333333333333'

/** With the switch on, main owns the pane, so main starts every slept-pane wake itself. */
describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('main wakes a slept pane it owns', () => {
  afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it("keeps the slept agent's handle and a mail wake's id through main's real start", async () => {
    const slept = await agentSleptPane()
    const spawned: Record<string, unknown>[] = []
    const controller = ptyControllerOf(slept.runtime)
    controller.spawn = committingSpawn(slept.runtime, async (args) => {
      spawned.push(args)
      return { id: WOKEN_PTY_ID }
    })

    await expect(
      slept.runtime.resumeSleptPaneForTest(WORKTREE_ID, PANE_KEY, { launchToken: 'mail-wake-1' })
    ).resolves.toBe(true)
    expect(spawned).toHaveLength(1)
    expect(spawned[0]).toMatchObject({
      tabId: TAB_ID,
      leafId: LEAF_ID,
      preAllocatedHandle: slept.handle,
      launchToken: 'mail-wake-1'
    })
    expect(slept.runtime.getTerminalHandleForPaneKey(PANE_KEY)).toBe(slept.handle)
    slept.db.close()
  })

  it('resumes an originless legacy record in a pane main holds, not a plain shell', async () => {
    const slept = await agentSleptPane({ origin: undefined })
    const spawned: Record<string, unknown>[] = []
    ptyControllerOf(slept.runtime).spawn = committingSpawn(slept.runtime, async (args) => {
      spawned.push(args)
      return { id: WOKEN_PTY_ID }
    })

    await expect(slept.runtime.resumeSleptPaneForTest(WORKTREE_ID, PANE_KEY, {})).resolves.toBe(
      true
    )
    expect(spawned).toEqual([
      expect.objectContaining({
        resumeProviderSession: { key: 'session_id', id: 'slept-session' }
      })
    ])
    slept.db.close()
  })

  it('wakes a slept agent by its handle after its window closes and the app keeps running', async () => {
    const slept = await agentSleptPane({}, { keepSleepRow: true })
    const starts = recordStarts(slept.runtime)
    slept.runtime.markGraphUnavailable(1)

    await expect(
      slept.runtime.wakeSleptAgentHandle(slept.handle, { timeoutMs: 5_000 })
    ).resolves.toBe(slept.handle)
    expect(starts).toEqual([{ paneKey: PANE_KEY, launchToken: undefined }])
    slept.db.close()
  })

  it('wakes a slept agent by its saved handle after the host restarts with no window', async () => {
    const slept = await agentSleptPane()
    const { runtime } = await createRuntime(slept.db, { restartOf: slept.runtime })
    const starts = recordStarts(runtime)

    await expect(runtime.wakeSleptAgentHandle(slept.handle, { timeoutMs: 5_000 })).resolves.toBe(
      slept.handle
    )
    expect(starts).toEqual([{ paneKey: PANE_KEY, launchToken: undefined }])
    slept.db.close()
  })

  it('tells a phone its open wakes a running slept agent and keeps a done one asleep when the window is closed', async () => {
    const slept = await agentSleptPane({ state: 'working' }, { keepSleepRow: true })
    recordStarts(slept.runtime)
    slept.runtime.markGraphUnavailable(1)

    await expect(
      slept.runtime.activateManagedWorktree(`id:${WORKTREE_ID}`, {
        clientKind: 'mobile',
        reader: undefined
      })
    ).resolves.toMatchObject({ sleepingAgentWake: 'requested' })

    persistSleepRecord(slept.runtime, { terminalHandle: slept.handle, state: 'done' })
    await expect(
      slept.runtime.activateManagedWorktree(`id:${WORKTREE_ID}`, {
        clientKind: 'mobile',
        reader: undefined
      })
    ).resolves.toMatchObject({ sleepingAgentWake: 'not-applicable' })
    slept.db.close()
  })

  it('starts one process when a handle wake and a workspace wake race', async () => {
    const slept = await agentSleptPane()
    const starts = recordStarts(slept.runtime)
    const handleWake = slept.runtime.wakeSleptAgentHandle(slept.handle, { timeoutMs: 5_000 })
    const workspaceWake = slept.runtime.resumeSleptWorkspaceAgents(WORKTREE_ID)

    await expect(handleWake).resolves.toBe(slept.handle)
    await workspaceWake
    expect(starts).toEqual([{ paneKey: PANE_KEY, launchToken: undefined }])
    slept.db.close()
  })

  it('starts one process when two attached windows publish and race first-view wakes on the same slept pane', async () => {
    const slept = await agentSleptPane()
    slept.runtime.attachWindow(2)
    await slept.runtime.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [{ tabId: TAB_ID, leafId: LEAF_ID, paneRuntimeId: 11, paneTitle: 'Win 1' }]
    })
    await slept.runtime.syncWindowGraph(2, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-2',
      mountedLeaves: [{ tabId: TAB_ID, leafId: LEAF_ID, paneRuntimeId: 22, paneTitle: 'Win 2' }]
    })
    const spawned: Record<string, unknown>[] = []
    let finishSpawn!: () => void
    ptyControllerOf(slept.runtime).spawn = committingSpawn(slept.runtime, (args) => {
      spawned.push(args)
      return new Promise<{ id: string }>((resolve) => {
        finishSpawn = () => resolve({ id: WOKEN_PTY_ID })
      })
    })

    const pane = { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_ID }
    const window1Wake = slept.runtime.ensureRestoredPaneStarted(pane, { targetsHost: true })
    const window2Wake = slept.runtime.ensureRestoredPaneStarted(pane, { targetsHost: true })
    // Wait until the single spawn is dispatched before resolving it so both callers genuinely race.
    for (let i = 0; i < 20 && spawned.length === 0; i += 1) {
      await new Promise((resolve) => setImmediate(resolve))
    }
    expect(spawned).toHaveLength(1)

    finishSpawn()
    const [first, second] = await Promise.all([window1Wake, window2Wake])
    expect(first).toEqual(expect.objectContaining({ id: WOKEN_PTY_ID }))
    expect(second).toEqual(expect.objectContaining({ id: WOKEN_PTY_ID }))
    expect(spawned).toHaveLength(1)
    slept.db.close()
  })

  it("launches a mail wake's resume under the wake's attempt id", async () => {
    const slept = await agentSleptPane()
    const starts = recordStarts(slept.runtime)

    await expect(
      slept.runtime.resumeSleptPaneForTest(WORKTREE_ID, PANE_KEY, { launchToken: 'mail-wake-1' })
    ).resolves.toBe(true)
    expect(starts).toEqual([{ paneKey: PANE_KEY, launchToken: 'mail-wake-1' }])
    slept.db.close()
  })

  it('leaves a tab-open-only pane asleep on a workspace wake', async () => {
    const slept = await agentSleptPane({ origin: 'quit', restoreOnTabOpenOnly: true })
    const starts = recordStarts(slept.runtime)

    await slept.runtime.resumeSleptWorkspaceAgents(WORKTREE_ID)
    expect(starts).toEqual([])

    persistSleepRecord(slept.runtime, { origin: 'quit' })
    await slept.runtime.resumeSleptWorkspaceAgents(WORKTREE_ID)
    expect(starts).toEqual([{ paneKey: PANE_KEY, launchToken: undefined }])
    slept.db.close()
  })

  it('starts nothing for a pane closed before its wake', async () => {
    const slept = await agentSleptPane()
    const starts = recordStarts(slept.runtime)
    closeTabFirst(slept.runtime, { worktreeId: WORKTREE_ID, tabId: TAB_ID })

    await expect(slept.runtime.resumeSleptPaneForTest(WORKTREE_ID, PANE_KEY, {})).resolves.toBe(
      false
    )
    await slept.runtime.resumeSleptWorkspaceAgents(WORKTREE_ID)
    expect(starts).toEqual([])
    slept.db.close()
  })

  it('starts nothing for a pane closed out of a split whose sibling keeps the tab', async () => {
    const slept = await agentSleptPane()
    const starts = recordStarts(slept.runtime)
    const sibling = {
      worktreeId: WORKTREE_ID,
      tabId: TAB_ID,
      leafId: SIBLING_LEAF_ID,
      ptyId: 'pty-sibling'
    }
    bindPaneFirst(slept.runtime, sibling)
    await storeOf(slept.runtime)!.applyLayoutCommand!(
      { type: 'closePane', workspace: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_ID },
      ['local']
    )

    // Main no longer holds the pane, so it starts nothing; the window answers for what it holds.
    await slept.runtime.resumeSleptPaneForTest(WORKTREE_ID, PANE_KEY, {})
    await slept.runtime.resumeSleptWorkspaceAgents(WORKTREE_ID)
    expect(starts).toEqual([])
    slept.db.close()
  })

  it('lists and shows a slept agent as the writable idle agent, with no stopped terminal', async () => {
    const slept = await agentSleptPane()
    const listed = (await slept.runtime.listTerminals()).terminals.find(
      (terminal) => terminal.handle === slept.handle
    )

    expect(listed).toMatchObject({ ptyId: null, connected: true, writable: true })
    await expect(slept.runtime.showTerminal(slept.handle)).resolves.toMatchObject({
      ptyId: null,
      writable: true
    })
    slept.db.close()
  })
})

/** An idle agent that Agent Sleep stopped in-session, its sleep record saved where main's layout
 *  reads it, and no window graph since. */
async function agentSleptPane(
  fields: Partial<SleepingAgentSessionRecord> = {},
  { keepSleepRow = false } = {}
) {
  const db = createDatabase('orca-slept-main-wake-')
  const rows: AgentStatusIpcPayload[] = []
  const { runtime } = await createRuntime(db, { getAgentStatusSnapshotForPane: () => rows })
  await driveToLiveIdle(runtime)
  const handle = runtime.getTerminalHandleForPaneKey(PANE_KEY)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slept-pane paths read only paneKey, receivedAt and paneSleep.
  rows.push({
    paneKey: PANE_KEY,
    receivedAt: 1,
    paneSleep: { ptyId: PTY_ID }
  } as AgentStatusIpcPayload)
  const settleStop = runtime.intentionalPtyStops.mark(PTY_ID, 'reversible', 'mailbox-incarnation')
  await runtime.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', { providerExitObserved: true })
  settleStop(true)
  persistSleepRecord(runtime, { terminalHandle: handle, ...fields })
  // Main re-composes its panes on the exit, with no window graph.
  await new Promise((resolve) => setImmediate(resolve))
  // Main's hook store keeps the sleep's row while the app runs; a restart starts with none.
  if (!keepSleepRow) {
    rows.splice(0)
  }
  return { db, runtime, handle }
}

function persistSleepRecord(
  runtime: Awaited<ReturnType<typeof createRuntime>>['runtime'],
  fields: Partial<SleepingAgentSessionRecord>
): void {
  const store = storeOf(runtime)!
  const session = store.getWorkspaceSession!('local')!
  const record: SleepingAgentSessionRecord = {
    paneKey: PANE_KEY,
    tabId: TAB_ID,
    worktreeId: WORKTREE_ID,
    agent: 'codex',
    origin: 'worktree-sleep',
    state: 'done',
    prompt: '',
    providerSession: { key: 'session_id', id: 'slept-session' },
    capturedAt: 1,
    updatedAt: 1,
    ...fields
  }
  store.setWorkspaceSession!(
    {
      ...session,
      sleepingAgentSessionsByPaneKey: {
        ...session.sleepingAgentSessionsByPaneKey,
        [PANE_KEY]: record
      }
    },
    'local'
  )
}

/** Main's starts, each answered by a resumed agent that turns idle in the pane under its saved name. */
function recordStarts(runtime: Awaited<ReturnType<typeof createRuntime>>['runtime']) {
  const starts: { paneKey: string; launchToken: string | undefined }[] = []
  runtime.startRestoredPane = async (pane, trigger: RestoredPaneTrigger) => {
    const paneKey = `${pane.tabId}:${pane.leafId}`
    starts.push({ paneKey, launchToken: trigger.launchToken })
    const name = runtime.sleptPaneHandleForSpawn(paneKey)
    registerBoundPty(runtime, WOKEN_PTY_ID, WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: LEAF_ID,
      incarnationId: 'woken-incarnation'
    })
    if (name) {
      runtime.registerPreAllocatedHandleForPty(WOKEN_PTY_ID, name)
    }
    queueMicrotask(() => runtime.onPtyData(WOKEN_PTY_ID, '\x1b]0;Codex done\x07', 1))
    return WOKEN_PTY_ID
  }
  return starts
}

function ptyControllerOf(
  runtime: Awaited<ReturnType<typeof createRuntime>>['runtime']
): RuntimePtyController {
  const controller: RuntimePtyController | null = runtime['ptyController']
  if (!controller) {
    throw new Error('the harness sets a PTY controller')
  }
  return controller
}
