// A view's startPane retires only the empty shell a hibernated agent left, never main's own resume still starting (#73557).
import { describe, expect, it, vi } from 'vitest'
import {
  REPO,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'

const TAB = 'tab-slept'
const LEAF = '55555555-5555-4555-8555-555555555555'
const PANE = `${TAB}:${LEAF}`

async function startSleptPane(bound: 'main-resume' | 'bare-shell'): Promise<string | undefined> {
  const fixture = await setupMainOwnedWorkspace()
  const { runtime } = fixture
  const spawnIds =
    bound === 'main-resume' ? ['pty-resumed', 'pty-replacement'] : ['pty-replacement']
  runtime.setPtyController({
    // As the real spawn does: the pane is bound in main's layout before the terminal registers.
    spawn: async () => {
      const id = spawnIds.shift() ?? 'pty-extra'
      fixture.bindPane(TAB, LEAF, id)
      return { id }
    },
    write: () => true,
    kill: () => true,
    getForegroundProcess: async () => null
  })
  vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
    id: WORKTREE_ID,
    path: REPO.path,
    connectionId: null,
    repo: null,
    folderWorkspace: null
  })
  await runtime.applyLayoutCommand({
    type: 'createTerminalTab',
    workspace: WORKTREE_ID,
    tabId: TAB,
    leafId: LEAF
  })
  if (bound === 'main-resume') {
    // Main's fresh launch of the slept agent's resume, which has printed nothing yet.
    await runtime.createTerminal(`id:${WORKTREE_ID}`, {
      tabId: TAB,
      leafId: LEAF,
      command: 'codex resume s',
      launchAgent: 'codex',
      launchConfig: { agentArgs: '', agentEnv: {} },
      presentation: 'background'
    })
  } else {
    fixture.bindPane(TAB, LEAF, 'pty-shell')
    runtime.registerPty('pty-shell', WORKTREE_ID, null, { tabId: TAB, leafId: LEAF })
  }
  // The pane still keeps the hibernation's done record.
  fixture.setSession({
    ...fixture.session(),
    sleepingAgentSessionsByPaneKey: {
      [PANE]: {
        paneKey: PANE,
        tabId: TAB,
        worktreeId: WORKTREE_ID,
        agent: 'codex',
        providerSession: { key: 'session_id', id: 's' },
        prompt: 'p',
        state: 'done',
        origin: 'worktree-sleep',
        capturedAt: 1,
        updatedAt: 1
      }
    }
  })
  const reply = await runtime.applyLayoutCommand({
    type: 'startPane',
    workspace: WORKTREE_ID,
    tabId: TAB,
    paneKey: PANE
  })
  expect(reply.ok).toBe(true)
  await runtime.settledPaneForAttach({ worktreeId: WORKTREE_ID, tabId: TAB, leafId: LEAF })
  return fixture.session().terminalLayoutsByTabId[TAB]?.ptyIdsByLeafId?.[LEAF]
}

describe('startPane on a hibernated pane whose terminal printed nothing yet', () => {
  it('keeps the agent resume main itself launched there', async () => {
    expect(await startSleptPane('main-resume')).toBe('pty-resumed')
  })

  it('replaces a bare shell no Orca launch holds', async () => {
    expect(await startSleptPane('bare-shell')).toBe('pty-replacement')
  })

  it('starts a pane whose previous PTY was stop-requested by sleep before session-killed lands (#73893)', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    runtime.setPtyController({
      spawn: async () => {
        fixture.bindPane(TAB, LEAF, 'pty-woken')
        return { id: 'pty-woken' }
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })
    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })
    await runtime.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    fixture.bindPane(TAB, LEAF, 'pty-dying')
    runtime.registerPty('pty-dying', WORKTREE_ID, null, { tabId: TAB, leafId: LEAF })
    // Whole-workspace sleep with no resume record (agent already exited to shell prompt) stops pty-dying.
    await runtime.applyLayoutCommand({
      type: 'sleep',
      workspace: WORKTREE_ID,
      tabId: TAB,
      records: []
    })
    // Before session-killed clears pty-dying.connected, startPane must not treat pty-dying as live.
    const reply = await runtime.applyLayoutCommand({
      type: 'startPane',
      workspace: WORKTREE_ID,
      tabId: TAB,
      paneKey: PANE
    })
    expect(reply.ok).toBe(true)
    await runtime.settledPaneForAttach({ worktreeId: WORKTREE_ID, tabId: TAB, leafId: LEAF })
    expect(fixture.session().terminalLayoutsByTabId[TAB]?.ptyIdsByLeafId?.[LEAF]).toBe('pty-woken')
  })

  it('restores the saved session when the terminal exited before its sleep was recorded', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    const ptyId = `${WORKTREE_ID}@@aaaaaaaa`
    const spawnedSessionIds: (string | undefined)[] = []
    runtime.setPtyController({
      spawn: async ({ sessionId }) => {
        spawnedSessionIds.push(sessionId)
        const id = sessionId ?? 'pty-fresh'
        fixture.bindPane(TAB, LEAF, id)
        return { id }
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })
    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })
    const pane = { workspace: WORKTREE_ID, tabId: TAB }
    await runtime.applyLayoutCommand({ type: 'createTerminalTab', ...pane, leafId: LEAF })
    fixture.bindPane(TAB, LEAF, ptyId)
    runtime.registerPty(ptyId, WORKTREE_ID, null, { tabId: TAB, leafId: LEAF })

    const settleStop = runtime.intentionalPtyStops.mark(ptyId, 'reversible', null)
    runtime.markPtyStopRequested(ptyId)
    await runtime.onPtyExit(ptyId, 0)
    settleStop(true)
    await runtime.applyLayoutCommand({
      type: 'sleep',
      ...pane,
      paneKeys: [PANE],
      records: [
        {
          paneKey: PANE,
          tabId: TAB,
          worktreeId: WORKTREE_ID,
          agent: 'codex',
          providerSession: { key: 'session_id', id: 's' },
          prompt: 'p',
          state: 'done',
          origin: 'worktree-sleep',
          capturedAt: 1,
          updatedAt: 1
        }
      ]
    })
    await runtime.applyLayoutCommand({ type: 'startPane', ...pane, paneKey: PANE })
    await runtime.settledPaneForAttach({ worktreeId: WORKTREE_ID, tabId: TAB, leafId: LEAF })

    expect(spawnedSessionIds).toEqual([ptyId])
    expect(fixture.session().terminalLayoutsByTabId[TAB]?.ptyIdsByLeafId?.[LEAF]).toBe(ptyId)
  })
})
