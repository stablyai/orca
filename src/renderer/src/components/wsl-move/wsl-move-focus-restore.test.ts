import { beforeEach, describe, expect, it, vi } from 'vitest'
import { loadWorktreeActivation } from '@/lib/workspace/activation/lazy-worktree-activation'
import type { WslMoveProgressEvent } from '../../../../shared/wsl-move/wsl-move-driver-types'

const { state, activateAndRevealWorkspace, findWorktreeById, findFolderWorkspaceOwner } =
  vi.hoisted(() => {
    const state: {
      activeWorktreeId: string | null
      activeWorkspaceKey: string | null
      activeView: string
    } = { activeWorktreeId: null, activeWorkspaceKey: null, activeView: 'terminal' }
    return {
      state,
      activateAndRevealWorkspace: vi.fn(),
      findWorktreeById: vi.fn((): object | null => ({ id: 'row' })),
      findFolderWorkspaceOwner: vi.fn((): object | null => ({ id: 'f-1' }))
    }
  })

vi.mock('@/store', () => ({ useAppStore: { getState: () => state } }))
vi.mock('@/lib/workspace/activation/worktree-activation', () => ({ activateAndRevealWorkspace }))
vi.mock('@/store/github/refresh/worktree-refresh', () => ({ findWorktreeById }))
vi.mock('@/lib/workspace/ownership/folder-workspace-runtime-owner', () => ({
  findFolderWorkspaceOwner
}))

const { restoreWslMoveFocus } = await import('./wsl-move-focus-restore')
const { noteWorkspaceSleepStarted } = await import('@/lib/workspace/sleep/workspace-sleep-cause')

const LOCAL_ID = 'repo-1::\\\\wsl.localhost\\Ubuntu\\home\\u\\p'
const refused: WslMoveProgressEvent = {
  distro: 'Ubuntu',
  step: 'pausing-terminals',
  result: { outcome: 'refused', code: 'wsl_move_pause_failed' },
  focusBeforePause: {
    activeWorktreeId: LOCAL_ID,
    activeWorkspaceKey: null,
    activeWorkspaceExecutionHostId: null
  }
}
const LOCAL = { revealInSidebar: false, executionHostId: 'local' }

describe("a refused move's focus", () => {
  beforeEach(async () => {
    await loadWorktreeActivation()
    state.activeWorktreeId = null
    state.activeWorkspaceKey = null
    state.activeView = 'terminal'
    activateAndRevealWorkspace.mockClear()
    findWorktreeById.mockReturnValue({ id: 'row' })
    findFolderWorkspaceOwner.mockReturnValue({ id: 'f-1' })
  })

  it.each<WslMoveProgressEvent['result']>([
    { outcome: 'refused', code: 'wsl_move_pause_failed' },
    { outcome: 'reset', migrationId: 'm', detail: 'put back' }
  ])("comes back to this computer's copy while nothing else is selected", (result) => {
    restoreWslMoveFocus({ ...refused, result })
    expect(activateAndRevealWorkspace).toHaveBeenCalledWith(LOCAL_ID, LOCAL)
  })

  it('comes back to a folder workspace too', () => {
    findWorktreeById.mockReturnValue(null)
    restoreWslMoveFocus({
      ...refused,
      focusBeforePause: {
        activeWorktreeId: null,
        activeWorkspaceKey: 'folder:f-1',
        activeWorkspaceExecutionHostId: null
      }
    })
    expect(findFolderWorkspaceOwner).toHaveBeenCalledWith(state, 'f-1', 'local')
    expect(activateAndRevealWorkspace).toHaveBeenCalledWith('folder:f-1', LOCAL)
  })

  it('leaves a selection the user made since', () => {
    state.activeWorktreeId = 'repo-2::C:\\src\\other'
    restoreWslMoveFocus(refused)
    state.activeWorktreeId = null
    state.activeWorkspaceKey = 'folder:f-2'
    restoreWslMoveFocus(refused)
    expect(activateAndRevealWorkspace).not.toHaveBeenCalled()
  })

  it('never selects a focus that named another host', () => {
    restoreWslMoveFocus({
      ...refused,
      focusBeforePause: {
        ...refused.focusBeforePause!,
        activeWorkspaceExecutionHostId: 'runtime:env'
      }
    })
    expect(activateAndRevealWorkspace).not.toHaveBeenCalled()
  })

  it('leaves the window on a view other than the workspace', () => {
    state.activeView = 'settings'
    restoreWslMoveFocus(refused)
    expect(activateAndRevealWorkspace).not.toHaveBeenCalled()
  })

  it('does nothing when the workspace is gone from this computer', () => {
    findWorktreeById.mockReturnValue(null)
    restoreWslMoveFocus(refused)
    expect(activateAndRevealWorkspace).not.toHaveBeenCalled()
  })

  it('never wakes a workspace the user put to sleep since the pause', () => {
    noteWorkspaceSleepStarted(LOCAL_ID, false)
    restoreWslMoveFocus(refused)
    expect(activateAndRevealWorkspace).not.toHaveBeenCalled()
    // The move's own pause sleep is the one it gives back.
    noteWorkspaceSleepStarted(LOCAL_ID, true)
    restoreWslMoveFocus(refused)
    expect(activateAndRevealWorkspace).toHaveBeenCalledTimes(1)
  })

  it('does nothing for a move that committed or may have', () => {
    restoreWslMoveFocus({
      ...refused,
      result: { outcome: 'waiting-for-host', migrationId: 'm', detail: 'x' }
    })
    expect(activateAndRevealWorkspace).not.toHaveBeenCalled()
  })
})
