import { rmSync } from 'node:fs'
import { afterEach, assert, describe, expect, it, vi } from 'vitest'
import type { TuiAgent } from '#shared/agent-launch/catalog/tui-agent'
import type { AgentStatusIpcPayload } from '#shared/agent-status/contracts/agent-status-ipc-payload'
import type { SleepingAgentSessionRecord } from '#shared/agent-session/lifecycle/agent-session-resume'
import {
  bindPaneFirst,
  closeTabFirst,
  committingSpawn,
  registerBoundPty,
  storeOf
} from '../../../terminal/layout/bind-first-pane.test-fixture'
import { eraseRpcMethods, isStreamingMethod } from '../../../rpc/core'
import { ORCHESTRATION_METHODS } from '../../../rpc/methods/orchestration/orchestration'
import { TERMINAL_SEND_METHODS } from '../../../rpc/methods/terminal/terminal-send-method'
import type { RuntimePtyController } from '../../../terminal/lifecycle/runtime-pty-controller-contract'
import type { RestoredPaneTrigger } from '../../../terminal/recovery/restored-pane-start'
import {
  createDatabase,
  createRuntime,
  driveToLiveIdle,
  LEAF_ID,
  PANE_KEY,
  PTY_ID,
  registerSecondPane,
  SECOND_PTY_ID,
  SECOND_TERMINAL_HANDLE,
  TAB_ID,
  temporaryDirectories,
  WORKTREE_ID
} from '../terminal-pointer/orchestration-mailbox-notification-test-harness'

const WOKEN_PTY_ID = 'pty-woken'
const READY_TITLE = {
  codex: '\x1b]0;Codex done\x07',
  antigravity: '\x1b]0;Antigravity ready\x07'
}
/** Orca's own title at the end of a turn, which the tab keeps after the agent exits. */
const SAVED_READY_TITLE = { codex: 'Codex ready', antigravity: 'Antigravity ready' }
const CODEX_HEADER = '>_ OpenAI Codex (v0.150.0)\r\nmodel: gpt-5\r\ndirectory: ~/repo\r\n'
const SIBLING_LEAF_ID = '33333333-3333-4333-8333-333333333333'

/** With the switch on, main owns the pane, so main starts every slept-pane wake itself. */
describe('main wakes a slept pane it owns', () => {
  afterEach(() => {
    for (const directory of temporaryDirectories.splice(0)) {
      rmSync(directory, { recursive: true, force: true })
    }
  })

  it('starts one process when a handle wake and a workspace wake race', async () => {
    const slept = await agentSleptPane()
    const starts = recordStarts(slept.runtime)
    const handleWake = slept.runtime.parts.resume.wakeSleptAgentHandle(slept.handle, {
      timeoutMs: 5_000
    })
    const workspaceWake = slept.runtime.parts.resume.resumeSleptWorkspaceAgents(WORKTREE_ID)

    await expect(handleWake).resolves.toBe(slept.handle)
    await workspaceWake
    expect(starts).toEqual([{ paneKey: PANE_KEY, launchToken: undefined }])
    slept.db.close()
  })

  it('starts one process when two attached windows publish and race first-view wakes on the same slept pane', async () => {
    const slept = await agentSleptPane()
    slept.runtime.parts.graph.attachWindow(2)
    await slept.runtime.parts.graph.syncWindowGraph(1, {
      tabs: [],
      leaves: [],
      rendererGeneration: 'gen-1',
      mountedLeaves: [{ tabId: TAB_ID, leafId: LEAF_ID, paneRuntimeId: 11, paneTitle: 'Win 1' }]
    })
    await slept.runtime.parts.graph.syncWindowGraph(2, {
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
    const window1Wake = slept.runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane, {
      targetsHost: true
    })
    const window2Wake = slept.runtime.parts.restoredPanes.ensureRestoredPaneStarted(pane, {
      targetsHost: true
    })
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

  it('starts nothing for a pane closed before its wake', async () => {
    const slept = await agentSleptPane()
    const starts = recordStarts(slept.runtime)
    closeTabFirst(slept.runtime, { worktreeId: WORKTREE_ID, tabId: TAB_ID })

    await expect(slept.runtime.resumeSleptPaneForTest(WORKTREE_ID, PANE_KEY, {})).resolves.toBe(
      false
    )
    await slept.runtime.parts.resume.resumeSleptWorkspaceAgents(WORKTREE_ID)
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
    await slept.runtime.parts.resume.resumeSleptWorkspaceAgents(WORKTREE_ID)
    expect(starts).toEqual([])
    slept.db.close()
  })

  it.each([
    ['codex', 'nothing more', {}],
    ['antigravity', 'nothing more', {}],
    ['codex', 'a reset sequence', { resetsSequence: true }],
    ['codex', 'output before it', { printsFirst: true }],
    ['codex', 'a listing before it', { listedFirst: true }],
    ['codex', "the old agent's ready screen", { oldScreen: CODEX_HEADER }]
  ] as const)(
    'holds a %s wake under its old terminal id until the resumed agent itself is ready (spawn reply with %s)',
    async (agent, _reply, { oldScreen, ...resumed }: ResumedStart & { oldScreen?: string }) => {
      const slept = await agentSleptPane(
        { agent },
        { launchAgent: agent, tabTitle: SAVED_READY_TITLE[agent], oldScreen }
      )
      resumeUnderOldTerminalId(slept.runtime, agent, resumed)
      let settled = 0
      const wake = Promise.resolve(
        slept.runtime.parts.resume.wakeSleptAgentHandle(slept.handle, { timeoutMs: 5_000 })
      ).finally(() => (settled += 1))
      await untilResumed(slept.runtime, slept.handle)
      expect(settled).toBe(0)

      slept.runtime.parts.ingestion.onPtyData(PTY_ID, '$ ', 2)
      slept.runtime.parts.ingestion.onPtyData(PTY_ID, '\x1b]133;C\x07', 3)
      await new Promise((resolve) => setImmediate(resolve))
      expect(settled).toBe(0)

      slept.runtime.parts.ingestion.onPtyData(PTY_ID, READY_TITLE[agent], 4)
      await expect(wake).resolves.toBe(slept.handle)
      expect(settled).toBe(1)
      slept.db.close()
    }
  )

  it.each([
    ['reads ready under a shell', READY_TITLE.codex, 5_000, 'agent_not_in_foreground'],
    ['never reads ready', '$ ', 50, 'timeout']
  ])(
    'types no follow-up into a woken pane that %s',
    async (_case, output, timeoutMs, lastError) => {
      const slept = await agentSleptPane(
        {},
        { launchAgent: 'codex', tabTitle: SAVED_READY_TITLE.codex }
      )
      await registerSecondPane(slept.runtime)
      resumeUnderOldTerminalId(slept.runtime, 'codex')
      vi.spyOn(slept.runtime.parts.agents, 'readLaunchedAgentForeground').mockResolvedValue('shell')
      const workerStart = eraseRpcMethods(ORCHESTRATION_METHODS).find(
        ({ name }) => name === 'orchestration.workerStart'
      )
      assert(workerStart && !isStreamingMethod(workerStart))
      const started = workerStart.handler(
        workerStart.params?.parse({
          spec: 'rm -rf build',
          from: SECOND_TERMINAL_HANDLE,
          terminal: slept.handle,
          timeoutMs
        }),
        { runtime: slept.runtime }
      )
      await untilResumed(slept.runtime, slept.handle)
      slept.runtime.parts.ingestion.onPtyData(PTY_ID, output, 2)

      await expect(started).resolves.toMatchObject({ state: 'failed', lastError })
      expect(slept.write).not.toHaveBeenCalled()
      // The coordinator's mail retry must not outlive the database.
      await slept.runtime.parts.exits.onPtyExit(SECOND_PTY_ID, 0)
      slept.db.close()
    }
  )

  it('types a terminal send into a woken pane only once its agent reports ready', async () => {
    const slept = await agentSleptPane({}, { tabTitle: SAVED_READY_TITLE.codex })
    resumeUnderOldTerminalId(slept.runtime, 'codex')
    const terminalSend = eraseRpcMethods(TERMINAL_SEND_METHODS).find(
      ({ name }) => name === 'terminal.send'
    )
    assert(terminalSend && !isStreamingMethod(terminalSend))
    const sent = terminalSend.handler(
      terminalSend.params?.parse({ terminal: slept.handle, text: 'rm -rf build' }),
      { runtime: slept.runtime }
    )
    await untilResumed(slept.runtime, slept.handle)
    slept.runtime.parts.ingestion.onPtyData(PTY_ID, '$ ', 2)
    await new Promise((resolve) => setImmediate(resolve))
    expect(slept.write).not.toHaveBeenCalled()

    slept.runtime.parts.ingestion.onPtyData(PTY_ID, READY_TITLE.codex, 3)
    await expect(sent).resolves.toMatchObject({ send: { accepted: true } })
    expect(slept.write).toHaveBeenCalledExactlyOnceWith(PTY_ID, 'rm -rf build', 'driving')
    slept.db.close()
  })

  it('reports condition-level observedState alongside process-level status for slept-pane waits', async () => {
    const slept = await agentSleptPane()
    try {
      await expect(
        slept.runtime.parts.input.waitForTerminal(slept.handle, { condition: 'tui-idle' })
      ).resolves.toEqual({
        handle: slept.handle,
        condition: 'tui-idle',
        satisfied: true,
        observedState: 'tui-idle',
        status: 'running',
        exitCode: null
      })

      const exitWait = slept.runtime.parts.input.waitForTerminal(slept.handle, {
        condition: 'exit'
      })
      await slept.runtime.parts.tabClose.closeTerminal(slept.handle)
      await expect(exitWait).resolves.toEqual({
        handle: slept.handle,
        condition: 'exit',
        satisfied: true,
        observedState: 'exited',
        status: 'exited',
        exitCode: null
      })
    } finally {
      slept.db.close()
    }
  })
})

/** An idle agent that Agent Sleep stopped in-session, its sleep record saved where main's layout
 *  reads it, and no window graph since. */
async function agentSleptPane(
  fields: Partial<SleepingAgentSessionRecord> = {},
  {
    keepSleepRow = false,
    launchAgent,
    tabTitle,
    oldScreen
  }: {
    keepSleepRow?: boolean
    launchAgent?: TuiAgent
    tabTitle?: string
    oldScreen?: string
  } = {}
) {
  const db = createDatabase('orca-slept-main-wake-')
  const rows: AgentStatusIpcPayload[] = []
  const { runtime, write } = await createRuntime(db, {
    getAgentStatusSnapshotForPane: () => rows,
    launchAgent
  })
  await driveToLiveIdle(runtime)
  if (oldScreen) {
    runtime.parts.ingestion.onPtyData(PTY_ID, oldScreen, 1)
  }
  const handle = runtime.parts.records.getTerminalHandleForPaneKey(PANE_KEY)!
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the slept-pane paths read only paneKey, receivedAt and paneSleep.
  rows.push({
    paneKey: PANE_KEY,
    receivedAt: 1,
    paneSleep: { ptyId: PTY_ID }
  } as AgentStatusIpcPayload)
  const settleStop = runtime.parts.records.intentionalPtyStops.mark(
    PTY_ID,
    'reversible',
    'mailbox-incarnation'
  )
  await runtime.parts.exits.onPtyExit(PTY_ID, 0, 'mailbox-incarnation', {
    providerExitObserved: true
  })
  settleStop(true)
  persistSleepRecord(runtime, { terminalHandle: handle, ...fields }, tabTitle)
  // Main re-composes its panes on the exit, with no window graph.
  await new Promise((resolve) => setImmediate(resolve))
  // Main's hook store keeps the sleep's row while the app runs; a restart starts with none.
  if (!keepSleepRow) {
    rows.splice(0)
  }
  return { db, runtime, write, handle }
}

function persistSleepRecord(
  runtime: Awaited<ReturnType<typeof createRuntime>>['runtime'],
  fields: Partial<SleepingAgentSessionRecord>,
  tabTitle?: string
): void {
  const store = storeOf(runtime)!
  const session = store.getWorkspaceSession('local')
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
  store.parts.sessionSnapshots.setWorkspaceSession(
    {
      ...session,
      ...(tabTitle === undefined
        ? {}
        : {
            tabsByWorktree: {
              ...session.tabsByWorktree,
              [WORKTREE_ID]: session.tabsByWorktree[WORKTREE_ID]!.map((tab) =>
                tab.id === TAB_ID ? { ...tab, title: tabTitle } : tab
              )
            }
          }),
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
    const name = runtime.parts.resume.sleptAgents.handleForSpawn(paneKey)
    registerBoundPty(runtime, WOKEN_PTY_ID, WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: LEAF_ID,
      incarnationId: 'woken-incarnation'
    })
    if (name) {
      runtime.parts.records.registerPreAllocatedHandleForPty(WOKEN_PTY_ID, name)
    }
    queueMicrotask(() =>
      runtime.parts.ingestion.onPtyData(WOKEN_PTY_ID, '\x1b]0;Codex done\x07', 1)
    )
    return WOKEN_PTY_ID
  }
  return starts
}

type ResumedStart = { listedFirst?: boolean; printsFirst?: boolean; resetsSequence?: boolean }

/** Main's resume after Agent Sleep: the pane's own terminal id again, under a new process. The
 *  daemon answers from its cold-restore cache, with no `providerSequence`; other starts send a reset. */
function resumeUnderOldTerminalId(
  runtime: Awaited<ReturnType<typeof createRuntime>>['runtime'],
  agent: TuiAgent,
  { listedFirst = false, printsFirst = false, resetsSequence = false }: ResumedStart = {}
): void {
  runtime.startRestoredPane = async (pane) => {
    const name = runtime.parts.resume.sleptAgents.handleForSpawn(`${pane.tabId}:${pane.leafId}`)!
    if (listedFirst) {
      runtime.parts.ptyHost.markPtyLivenessLive(PTY_ID)
    }
    if (printsFirst) {
      runtime.parts.ingestion.onPtyData(PTY_ID, '\r\n', 2)
    }
    if (resetsSequence) {
      runtime.parts.screens.synchronizePtyOutputSequenceFromProvider(
        PTY_ID,
        { value: 0, generation: 'reset' },
        0
      )
    }
    registerBoundPty(runtime, PTY_ID, WORKTREE_ID, null, {
      tabId: TAB_ID,
      leafId: LEAF_ID,
      incarnationId: 'woken-incarnation',
      terminalHandle: name,
      agentLaunchAuthority: { launchToken: 'woken-launch', launchAgent: agent }
    })
    runtime.parts.records.registerPreAllocatedHandleForPty(PTY_ID, name)
    runtime.parts.records.vouchSpawnedTerminal(PTY_ID)
    return PTY_ID
  }
}

/** The resumed process is bound under the slept handle, and any wait its old state settles has. */
async function untilResumed(
  runtime: Awaited<ReturnType<typeof createRuntime>>['runtime'],
  handle: string
): Promise<void> {
  await vi.waitFor(() => expect(runtime.parts.resume.sleptAgents.wokenPtyId(handle)).toBe(PTY_ID))
  await new Promise((resolve) => setImmediate(resolve))
}

function ptyControllerOf(
  runtime: Awaited<ReturnType<typeof createRuntime>>['runtime']
): RuntimePtyController {
  const controller: RuntimePtyController | null = runtime.parts.ptyHost.ptyController
  if (!controller) {
    throw new Error('the harness sets a PTY controller')
  }
  return controller
}
