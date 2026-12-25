// An agent.launch's early tab in main's layout: main's own start of that pane waits for the launch
// instead of spawning a second agent into it (#71312).
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  forgetFailedAgentLaunches,
  resolveAgentLaunchPaneVerdict,
  trackRunningAgentLaunchPane
} from '../../../agent-launch/agent-launch-pane-attachment'
import { AGENT_LAUNCH_PANE_REFUSED_CODE } from '../../../../shared/agent-launch/contracts/agent-launch-pane-verdict'
import { makePaneKey } from '../../../../shared/workspace-layout/stable-pane-id'
import {
  REPO,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'

const TAB = 'tab-launch'
const LEAF = '66666666-6666-4666-8666-666666666666'
const LAUNCH_PTY = 'pty-launch'
const pane = { worktreeId: WORKTREE_ID, tabId: TAB, leafId: LEAF }
const finishers: (() => void)[] = []

afterEach(() => {
  for (const finish of finishers.splice(0)) {
    finish()
  }
  forgetFailedAgentLaunches(WORKTREE_ID, null)
})

const flush = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

async function setupEarlyLaunchTab() {
  const fixture = await setupMainOwnedWorkspace()
  const { runtime } = fixture
  const spawn = vi.fn(async (): Promise<{ id: string }> => ({ id: 'pty-competing' }))
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: spawn, write and kill are the controller calls a start makes.
  runtime.setPtyController({
    spawn,
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  } as never)
  vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
    id: WORKTREE_ID,
    path: REPO.path,
    connectionId: null,
    repo: null,
    folderWorkspace: null
  })
  // As publishAgentLaunchTabEarly: tracked before main writes the tab.
  const launch = trackRunningAgentLaunchPane({
    worktreeId: WORKTREE_ID,
    paneKey: makePaneKey(TAB, LEAF)
  })
  finishers.push(() => launch.finish({ kind: 'proceed' }))
  await runtime.applyLayoutCommand({
    type: 'createTerminalTab',
    workspace: WORKTREE_ID,
    tabId: TAB,
    leafId: LEAF,
    creation: { launchAgent: 'claude' }
  })
  return { fixture, runtime, spawn, launch }
}

describe('main’s start of an agent launch’s early pane', () => {
  it('attaches to the launch’s agent instead of spawning another', async () => {
    const { fixture, runtime, spawn, launch } = await setupEarlyLaunchTab()

    const started = runtime.ensureRestoredPaneStarted(pane)
    await flush()
    expect(spawn).not.toHaveBeenCalled()

    // The launch's own spawn binds the pane, then its agent binds.
    fixture.bindPane(TAB, LEAF, LAUNCH_PTY)
    runtime.registerPty(LAUNCH_PTY, WORKTREE_ID, null, { tabId: TAB, leafId: LEAF })
    launch.agentBound()

    await expect(started).resolves.toEqual({ id: LAUNCH_PTY })
    expect(spawn).not.toHaveBeenCalled()
  })

  it('starts nothing in a pane its launch withdrew', async () => {
    const { runtime, spawn, launch } = await setupEarlyLaunchTab()

    const started = runtime.ensureRestoredPaneStarted(pane)
    await flush()
    launch.finish({ kind: 'withdrawn' })

    await expect(started).rejects.toThrow(AGENT_LAUNCH_PANE_REFUSED_CODE)
    expect(spawn).not.toHaveBeenCalled()
  })

  it('reports a failed launch to the view instead of starting, until a Restart replaces it', async () => {
    const { fixture, runtime, spawn, launch } = await setupEarlyLaunchTab()
    const report = vi.spyOn(runtime, 'reportAgentLaunchPaneVerdict')
    const failed = { kind: 'not-started', code: 'agent_session_exited_during_start' } as const
    launch.finish(failed)

    await expect(runtime.ensureRestoredPaneStarted(pane)).rejects.toThrow(
      AGENT_LAUNCH_PANE_REFUSED_CODE
    )
    expect(report).toHaveBeenCalledWith(pane, failed)
    expect(spawn).not.toHaveBeenCalled()

    // The real spawn binds its terminal in main's layout before it registers.
    spawn.mockImplementation(async () => {
      fixture.bindPane(TAB, LEAF, 'pty-restarted')
      return { id: 'pty-restarted' }
    })
    await expect(
      runtime.ensureRestoredPaneStarted(pane, { byLayoutCommand: true, trackAsWindowStart: true })
    ).resolves.toMatchObject({ id: 'pty-restarted' })

    // A later wake or mail start of the pane, once that agent stops, meets no launch gate.
    expect(
      resolveAgentLaunchPaneVerdict(
        { worktreeId: WORKTREE_ID, paneKey: makePaneKey(TAB, LEAF) },
        () => false
      )
    ).toBeNull()
  })
})
