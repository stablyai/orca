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

describe('startPane on a hibernated pane whose terminal printed nothing yet', () => {
  it('starts a pane whose previous PTY was stop-requested by sleep before session-killed lands (#73893)', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    runtime.parts.ptyHost.setPtyController({
      spawn: async () => {
        fixture.bindPane(TAB, LEAF, 'pty-woken')
        return { id: 'pty-woken' }
      },
      write: () => true,
      kill: () => true,
      getForegroundProcess: async () => null
    })
    vi.spyOn(runtime.parts.catalog, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })
    await runtime.parts.layout.applyLayoutCommand({
      type: 'createTerminalTab',
      workspace: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    fixture.bindPane(TAB, LEAF, 'pty-dying')
    runtime.parts.registry.registerPty('pty-dying', WORKTREE_ID, null, { tabId: TAB, leafId: LEAF })
    // Whole-workspace sleep with no resume record (agent already exited to shell prompt) stops pty-dying.
    await runtime.parts.layout.applyLayoutCommand({
      type: 'sleep',
      workspace: WORKTREE_ID,
      tabId: TAB,
      records: []
    })
    // Before session-killed clears pty-dying.connected, startPane must not treat pty-dying as live.
    const reply = await runtime.parts.layout.applyLayoutCommand({
      type: 'startPane',
      workspace: WORKTREE_ID,
      tabId: TAB,
      paneKey: PANE
    })
    expect(reply.ok).toBe(true)
    await runtime.parts.mobileTerminals.settledPaneForAttach({
      worktreeId: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })
    expect(fixture.session().terminalLayoutsByTabId[TAB]?.ptyIdsByLeafId?.[LEAF]).toBe('pty-woken')
  })

  it('restores the saved session when the terminal exited before its sleep was recorded', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    const ptyId = `${WORKTREE_ID}@@aaaaaaaa`
    const spawnedSessionIds: (string | undefined)[] = []
    runtime.parts.ptyHost.setPtyController({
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
    vi.spyOn(runtime.parts.catalog, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: null,
      repo: null,
      folderWorkspace: null
    })
    const pane = { workspace: WORKTREE_ID, tabId: TAB }
    await runtime.parts.layout.applyLayoutCommand({
      type: 'createTerminalTab',
      ...pane,
      leafId: LEAF
    })
    fixture.bindPane(TAB, LEAF, ptyId)
    runtime.parts.registry.registerPty(ptyId, WORKTREE_ID, null, { tabId: TAB, leafId: LEAF })

    const settleStop = runtime.parts.records.intentionalPtyStops.mark(ptyId, 'reversible', null)
    runtime.parts.ptyHost.markPtyStopRequested(ptyId)
    await runtime.parts.exits.onPtyExit(ptyId, 0)
    settleStop(true)
    await runtime.parts.layout.applyLayoutCommand({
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
    await runtime.parts.layout.applyLayoutCommand({ type: 'startPane', ...pane, paneKey: PANE })
    await runtime.parts.mobileTerminals.settledPaneForAttach({
      worktreeId: WORKTREE_ID,
      tabId: TAB,
      leafId: LEAF
    })

    expect(spawnedSessionIds).toEqual([ptyId])
    expect(fixture.session().terminalLayoutsByTabId[TAB]?.ptyIdsByLeafId?.[LEAF]).toBe(ptyId)
  })
})
