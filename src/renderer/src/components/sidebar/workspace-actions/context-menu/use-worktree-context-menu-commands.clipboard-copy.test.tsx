// @vitest-environment happy-dom
import { cleanup, renderHook, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { useWorktreeContextMenuCommands } from './use-worktree-context-menu-commands'

const { toastError } = vi.hoisted(() => ({ toastError: vi.fn() }))
vi.mock('sonner', () => ({ toast: { error: toastError, success: vi.fn() } }))

type Args = Parameters<typeof useWorktreeContextMenuCommands>[0]

const baseWorktree = makeWorktree({ id: 'worktree-1', repoId: 'repo-1', hostId: 'local' })

function makeArgs(worktree = baseWorktree): Args {
  return {
    activeContextWorktrees: [worktree],
    batchDeleteWorktrees: [],
    createGroupDialogActiveRef: { current: false },
    createProjectGroup: vi.fn(),
    folderWorkspaceId: null,
    getState: () => useAppStore.getState(),
    isMultiContext: false,
    moveProjectToGroup: vi.fn(),
    openedDeleteTarget: null,
    openModal: vi.fn(),
    repo: null,
    scopeRef: { current: null },
    setCreateGroupDialogOpen: vi.fn(),
    setMenuOpenState: vi.fn(),
    setWorkspaceUnreadByUser: vi.fn(),
    setWorktreesPinnedAndReveal: vi.fn(),
    showsUnread: false,
    sleepableWorktrees: [],
    subtreeSleepableWorktrees: [],
    updateWorktreeMeta: vi.fn(),
    validParent: null,
    worktree,
    statusesForWorktree: () => []
  }
}

describe('worktree context menu clipboard copies', () => {
  const writeClipboardText = vi.fn<(text: string) => Promise<void>>()
  const renameFailureOutput = vi.fn<(args: { worktreeId: string }) => Promise<string | null>>()

  beforeEach(() => {
    writeClipboardText.mockReset().mockResolvedValue(undefined)
    renameFailureOutput.mockReset().mockResolvedValue('full rename failure output')
    Reflect.set(window, 'api', {
      ui: { writeClipboardText },
      worktrees: { getBranchRenameFailureOutput: renameFailureOutput }
    })
  })

  afterEach(() => {
    cleanup()
    Reflect.deleteProperty(window, 'api')
    vi.clearAllMocks()
  })

  it('toasts failed copy path, name and rename error copies without unhandled rejections', async () => {
    const unhandled = vi.fn()
    process.on('unhandledRejection', unhandled)
    writeClipboardText.mockRejectedValue(new Error('xclip exited with 1'))
    const worktree = makeWorktree({
      id: 'worktree-1',
      repoId: 'repo-1',
      hostId: 'local',
      displayName: 'My Workspace',
      firstAgentMessageRenameError: 'stored rename failure'
    })
    const { result } = renderHook(() => useWorktreeContextMenuCommands(makeArgs(worktree)))

    result.current.handleCopyPath()
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy the path.", { description: undefined })
    )

    result.current.handleCopyName()
    await waitFor(() =>
      expect(toastError).toHaveBeenCalledWith("Couldn't copy", { description: undefined })
    )

    result.current.handleCopyRenameError()
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(3))
    expect(writeClipboardText.mock.calls.map(([text]) => text)).toEqual([
      worktree.path,
      'My Workspace',
      'full rename failure output'
    ])
    await new Promise((resolve) => setTimeout(resolve, 0))
    expect(unhandled).not.toHaveBeenCalled()
    process.off('unhandledRejection', unhandled)
  })

  it('keeps successful copy path and name copies free of failure toasts', async () => {
    const { result } = renderHook(() => useWorktreeContextMenuCommands(makeArgs()))

    result.current.handleCopyPath()
    result.current.handleCopyName()

    await waitFor(() => expect(writeClipboardText).toHaveBeenCalledTimes(2))
    expect(toastError).not.toHaveBeenCalled()
  })
})
