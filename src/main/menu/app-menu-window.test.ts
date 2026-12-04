import { describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../shared/execution-host/execution-host'
import { MAIN_WINDOW_KEY, workspaceIdentityOf } from '../../shared/window-ownership/window-claims'
import type { OwnershipMoveFailedNotice } from '../../shared/window-ownership/window-ownership-contracts'
import { executeMoveWorkspaceToNewWindowFromMenu } from './app-menu-window'

describe('executeMoveWorkspaceToNewWindowFromMenu', () => {
  it('notifies the focused window instead of silently doing nothing when there is no active workspace', async () => {
    const sendMoveFailed = vi.fn<(notice: OwnershipMoveFailedNotice) => void>()
    const claim = vi.fn()
    const ok = await executeMoveWorkspaceToNewWindowFromMenu({
      ownership: {
        activeWorkspaceOf: () => null,
        claim
      },
      focusedWindowKey: MAIN_WINDOW_KEY,
      focusedWindowKind: 'main',
      sendMoveFailed
    })

    expect(ok).toBe(false)
    expect(claim).not.toHaveBeenCalled()
    expect(sendMoveFailed).toHaveBeenCalledWith({
      workspaces: [],
      targetWindowKey: '',
      reason: 'no_active_workspace'
    })
  })

  it('notifies the focused window when claiming the active workspace is refused (e.g. archived)', async () => {
    const sendMoveFailed = vi.fn<(notice: OwnershipMoveFailedNotice) => void>()
    const ok = await executeMoveWorkspaceToNewWindowFromMenu({
      ownership: {
        activeWorkspaceOf: () => ({ hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo::/wt1' }),
        claim: async () => ({ ok: false, code: 'workspace_archived' })
      },
      focusedWindowKey: MAIN_WINDOW_KEY,
      focusedWindowKind: 'main',
      sendMoveFailed
    })

    expect(ok).toBe(false)
    expect(sendMoveFailed).toHaveBeenCalledWith({
      workspaces: [workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo::/wt1')],
      targetWindowKey: '',
      reason: 'workspace_archived'
    })
  })

  it('does not double-notify on commit_failed because commit rollback already emits moveFailed', async () => {
    const sendMoveFailed = vi.fn<(notice: OwnershipMoveFailedNotice) => void>()
    const ok = await executeMoveWorkspaceToNewWindowFromMenu({
      ownership: {
        activeWorkspaceOf: () => ({ hostId: LOCAL_EXECUTION_HOST_ID, workspaceKey: 'repo::/wt1' }),
        claim: async () => ({ ok: false, code: 'commit_failed' })
      },
      focusedWindowKey: MAIN_WINDOW_KEY,
      focusedWindowKind: 'main',
      sendMoveFailed
    })

    expect(ok).toBe(false)
    expect(sendMoveFailed).not.toHaveBeenCalled()
  })
})
