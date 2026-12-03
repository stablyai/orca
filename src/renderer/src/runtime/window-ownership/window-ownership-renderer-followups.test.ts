// Renderer tests for O1 follow-ups: R1 post-reply release hold drain + workspace clear, F7 guard bypass, F8 created-elsewhere.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { LOCAL_EXECUTION_HOST_ID } from '../../../../shared/execution-host/execution-host'
import {
  MAIN_WINDOW_KEY,
  workspaceIdentityOf
} from '../../../../shared/window-ownership/window-claims'
import {
  abortOwnershipReleaseHold,
  beginOwnershipReleaseHold,
  captureOwnershipHeldInput,
  clearOwnershipReleaseHoldForPty,
  clearOwnershipReleaseHoldsForWorkspaces,
  setOwnershipReleasePostReplyDrain,
  takeOwnershipHeldInput
} from './pty-ownership-release-hold'
import {
  isCreatedWorkspaceOwnedElsewhere,
  setWindowOwnershipSnapshot
} from '@/lib/workspace/ownership/window-ownership-client'
import { createSetActiveWorktree } from '@/store/slices/worktrees/session/set-active-worktree'
import { createSetActiveFolderWorkspace } from '@/store/slices/worktrees/session/set-active-folder-workspace'
import { folderWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'

type TestWindow = {
  api?: {
    ownership?: {
      windowKey: string
      select: ReturnType<typeof vi.fn>
    }
  }
}

describe('O1 renderer follow-ups: release hold drain (REVIEW-55819 R1)', () => {
  afterEach(() => {
    setOwnershipReleasePostReplyDrain(null)
    abortOwnershipReleaseHold('tx-1', () => {})
    abortOwnershipReleaseHold('tx-2', () => {})
  })

  it('R1a. drains keys typed after ownership:released when pty:detached clears the hold', () => {
    const drained: { transferId: string; heldInput: Record<string, string> }[] = []
    setOwnershipReleasePostReplyDrain((transferId, heldInput) => {
      drained.push({ transferId, heldInput })
    })

    beginOwnershipReleaseHold('tx-1', ['pty-1'], new Map([['pty-1', 'repo::/ws1']]))
    expect(captureOwnershipHeldInput('pty-1', 'before-reply')).toBe(true)
    expect(takeOwnershipHeldInput('tx-1')).toEqual({ 'pty-1': 'before-reply' })

    // Keys typed between ownership:released and pty:detached are captured and drained on detach.
    expect(captureOwnershipHeldInput('pty-1', 'after-reply')).toBe(true)
    clearOwnershipReleaseHoldForPty('pty-1', { drainRemaining: true })
    expect(drained).toEqual([{ transferId: 'tx-1', heldInput: { 'pty-1': 'after-reply' } }])

    // Hold is now cleared and subsequent detach/cleanup is a no-op (never double-delivered).
    expect(captureOwnershipHeldInput('pty-1', 'later')).toBe(false)
    clearOwnershipReleaseHoldForPty('pty-1', { drainRemaining: true })
    expect(drained).toHaveLength(1)
  })

  it('R1b. clears and drains holds by workspace without consulting the renderer tab store', () => {
    const drained: { transferId: string; heldInput: Record<string, string> }[] = []
    setOwnershipReleasePostReplyDrain((transferId, heldInput) => {
      drained.push({ transferId, heldInput })
    })

    beginOwnershipReleaseHold(
      'tx-2',
      ['pty-1', 'pty-2'],
      new Map([
        ['pty-1', 'repo::/ws1'],
        ['pty-2', 'repo::/ws2']
      ])
    )
    expect(takeOwnershipHeldInput('tx-2')).toEqual({})
    expect(captureOwnershipHeldInput('pty-1', 'post-reply-ws1')).toBe(true)
    expect(captureOwnershipHeldInput('pty-2', 'still-held-ws2')).toBe(true)

    // Clearing only ws1 drains ws1's held keys and leaves ws2's hold intact.
    clearOwnershipReleaseHoldsForWorkspaces(new Set(['repo::/ws1']), { drainRemaining: true })
    expect(drained).toEqual([{ transferId: 'tx-2', heldInput: { 'pty-1': 'post-reply-ws1' } }])
    expect(captureOwnershipHeldInput('pty-1', 'x')).toBe(false)
    expect(captureOwnershipHeldInput('pty-2', '-more')).toBe(true)
  })
})

describe('O1 renderer follow-ups: guard bypass and created-elsewhere (REVIEW-55791 F7, F8)', () => {
  const originalWindow = globalThis.window

  beforeEach(() => {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
  })

  afterEach(() => {
    setWindowOwnershipSnapshot({ claims: [], ownerByWorkspace: {} })
    Object.defineProperty(globalThis, 'window', {
      value: originalWindow,
      configurable: true,
      writable: true
    })
  })

  function installFakeWindow(windowKey: string) {
    const select = vi.fn(async () => ({ ok: true }))
    const fakeWindow: TestWindow = {
      api: {
        ownership: { windowKey, select }
      }
    }
    Object.defineProperty(globalThis, 'window', {
      value: fakeWindow,
      configurable: true,
      writable: true
    })
    return { select }
  }

  it('F7. main-routed activations (fromOwnerRouting) skip the renderer ownership guard on a stale snapshot', () => {
    // Secondary window at boot before ownership.get() resolves has an empty snapshot.
    const { select } = installFakeWindow('win-2')
    const folderId = 'folder-1'
    const folderKey = folderWorkspaceKey(folderId)
    let state: Record<string, unknown> = {
      activeRepoId: null,
      activeWorktreeId: null,
      activeWorkspaceKey: null,
      activeWorkspaceExecutionHostId: null,
      activePendingCreationId: null,
      activeFileId: null,
      activeBrowserTabId: null,
      activeTabType: 'terminal',
      activeTabTypeByWorktree: {},
      activeTabId: null,
      rightSidebarExplorerView: 'files',
      everActivatedWorktreeIds: new Set<string>(),
      tabsByWorktree: {},
      ptyIdsByTabId: {},
      openFiles: [],
      browserTabsByWorktree: {},
      unifiedTabsByWorktree: {},
      groupsByWorktree: {},
      layoutByWorktree: {},
      activeGroupIdByWorktree: {},
      activeFileIdByWorktree: {},
      activeBrowserTabIdByWorktree: {},
      activeTabIdByWorktree: {},
      repos: [],
      worktreesByRepo: {
        'repo-a': [{ id: 'repo-a::/ws2', repoId: 'repo-a', hostId: LOCAL_EXECUTION_HOST_ID }]
      },
      detectedWorktreesByRepo: {},
      folderWorkspaces: [{ id: folderId, executionHostId: LOCAL_EXECUTION_HOST_ID }],
      projectGroups: [],
      refreshGitHubForWorktreeIfStale: () => {}
    }
    const set: Parameters<typeof createSetActiveWorktree>[0] = (updater) => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake store state for activation guard unit test.
      const patch = typeof updater === 'function' ? updater(state as never) : updater
      if (patch && typeof patch === 'object' && patch !== state) {
        Object.assign(state, patch)
      }
    }
    const get: Parameters<typeof createSetActiveWorktree>[1] = () => {
      // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: minimal fake store state for activation guard unit test.
      return state as never
    }

    const setActiveWorktree = createSetActiveWorktree(set, get)
    const setActiveFolderWorkspace = createSetActiveFolderWorkspace(set, get)

    // Without fromOwnerRouting, stale snapshot routes to ownership.select and refuses local activation.
    expect(setActiveWorktree('repo-a::/ws2', LOCAL_EXECUTION_HOST_ID)).toBe(false)
    expect(select).toHaveBeenCalledTimes(1)
    expect(state.activeWorktreeId).toBeNull()

    // With fromOwnerRouting: true (main already routed ui:activateWorktree), activates locally without bouncing.
    select.mockClear()
    expect(
      setActiveWorktree('repo-a::/ws2', LOCAL_EXECUTION_HOST_ID, { fromOwnerRouting: true })
    ).toBe(true)
    expect(select).not.toHaveBeenCalled()
    expect(state.activeWorktreeId).toBe('repo-a::/ws2')

    // Folder workspace activation with fromOwnerRouting: true also skips bouncing.
    expect(
      setActiveFolderWorkspace(folderId, LOCAL_EXECUTION_HOST_ID, { fromOwnerRouting: true })
    ).toBe(true)
    expect(select).not.toHaveBeenCalled()
    expect(state.activeWorkspaceKey).toBe(folderKey)
  })

  it('F8. identifies workspaces created for another owner window so creator skips local activation', () => {
    installFakeWindow(MAIN_WINDOW_KEY)
    expect(isCreatedWorkspaceOwnedElsewhere('win-project')).toBe(true)
    expect(isCreatedWorkspaceOwnedElsewhere(MAIN_WINDOW_KEY)).toBe(false)
    expect(isCreatedWorkspaceOwnedElsewhere(undefined)).toBe(false)

    installFakeWindow('win-project')
    expect(isCreatedWorkspaceOwnedElsewhere('win-project')).toBe(false)
    expect(isCreatedWorkspaceOwnedElsewhere(MAIN_WINDOW_KEY)).toBe(true)
    // Verify identity helper remains consistent with local host.
    expect(workspaceIdentityOf(LOCAL_EXECUTION_HOST_ID, 'repo-a::/ws1')).toBe('local|repo-a::/ws1')
  })
})
