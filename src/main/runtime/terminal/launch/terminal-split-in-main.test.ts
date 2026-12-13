import { describe, expect, it, vi } from 'vitest'
import { ORCA_LAYOUT_OWNER_IS_MAIN } from '../../../../shared/workspace-layout/layout-owner-switch'
import { collectLeafIds } from '../../../../shared/workspace-layout/terminal-topology/terminal-pane-layout-tree'
import {
  LEAF_A,
  PTY_A,
  REPO,
  TAB_ID,
  WORKTREE_ID,
  setupMainOwnedWorkspace
} from '../layout/main-owned-workspace-runtime-fixture'

const NEW_LEAF = '33333333-3333-4333-8333-333333333333'

// Main writes the split into its parent's partition, then starts the terminal where the workspace launches.
describe.runIf(ORCA_LAYOUT_OWNER_IS_MAIN)('a window split main starts', () => {
  it('runs on the workspace’s connection even when the tab’s partition is local', async () => {
    const fixture = await setupMainOwnedWorkspace()
    const { runtime } = fixture
    const spawn = vi.fn(async (_args: { connectionId?: string | null; cwd?: string }) => ({
      id: 'pty-new'
    }))
    runtime.setPtyController({
      write: () => true,
      kill: () => true,
      spawn,
      getCwd: async (ptyId: string) => (ptyId === PTY_A ? '/workspace/src' : null),
      getForegroundProcess: async () => null
    })
    vi.spyOn(runtime, 'resolveTerminalWorkspaceLaunchScope').mockResolvedValue({
      id: WORKTREE_ID,
      path: REPO.path,
      connectionId: 'ssh-target',
      repo: null,
      folderWorkspace: null
    })

    await runtime.splitTerminalPane(
      { worktreeId: WORKTREE_ID, tabId: TAB_ID, leafId: LEAF_A },
      {
        direction: 'vertical',
        newLeafId: NEW_LEAF,
        inheritCwd: { fallback: '/fallback' },
        keepPaneOnStartFailure: true
      }
    )

    expect(spawn).toHaveBeenCalledTimes(1)
    expect(spawn.mock.calls[0]?.[0]).toMatchObject({
      connectionId: 'ssh-target',
      cwd: '/workspace/src'
    })
    expect(collectLeafIds(fixture.session().terminalLayoutsByTabId[TAB_ID]?.root)).toEqual([
      LEAF_A,
      NEW_LEAF
    ])
  })
})
