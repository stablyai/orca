// @vitest-environment happy-dom

import type React from 'react'
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import { ConfirmationDialogContext } from '@/components/dismiss/confirmation/confirmation-dialog-context'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import { TEST_REPO } from '@/store/repos/repo.test-fixture'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import DeleteWorktreeDialog from '../deletion/DeleteWorktreeDialog'
import WorktreeContextMenu from './WorktreeContextMenu'

const declineConfirmation = async (): Promise<boolean> => false
const isMac = navigator.userAgent.includes('Mac')
const deleteChord = isMac
  ? { key: 'Backspace', code: 'Backspace', metaKey: true, shiftKey: true }
  : { key: 'Backspace', code: 'Backspace', ctrlKey: true, shiftKey: true }

// Both load lazily on first use; a cold import must not count against the waits below.
beforeAll(async () => {
  await import('./WorktreeContextMenuPopup')
  await import('../deletion/delete-worktree-flow')
})

afterEach(() => {
  cleanup()
  useAppStore.setState(useAppStore.getInitialState(), true)
})

function renderMenu(ui: React.ReactElement): void {
  render(
    <ConfirmationDialogContext.Provider value={declineConfirmation}>
      <TooltipProvider>{ui}</TooltipProvider>
    </ConfirmationDialogContext.Provider>
  )
}

async function flushDeferredDelete(): Promise<void> {
  await act(async () => {
    await new Promise((resolve) => window.setTimeout(resolve, 0))
  })
}

describe('WorktreeContextMenu delete shortcut', () => {
  it('closes the menu, opens confirmation for the right-clicked workspace, and restores pointer events', async () => {
    const activeWorktree = makeWorktree({
      id: `${TEST_REPO.id}::/active`,
      repoId: TEST_REPO.id,
      instanceId: 'active-instance',
      displayName: 'Active Workspace'
    })
    const targetWorktree = makeWorktree({
      id: `${TEST_REPO.id}::/target`,
      repoId: TEST_REPO.id,
      instanceId: 'target-instance',
      displayName: 'Target Workspace'
    })
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [activeWorktree, targetWorktree] },
      activeWorktreeId: activeWorktree.id
    })

    renderMenu(
      <>
        <WorktreeContextMenu worktree={targetWorktree}>
          <div>Target Workspace</div>
        </WorktreeContextMenu>
        <DeleteWorktreeDialog />
      </>
    )

    fireEvent.contextMenu(screen.getByText('Target Workspace'))
    const menu = await screen.findByRole('menu')
    fireEvent.keyDown(menu, deleteChord)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await flushDeferredDelete()

    expect(useAppStore.getState().activeModal).toBe('delete-worktree')
    expect(useAppStore.getState().modalData.worktreeId).toBe(targetWorktree.id)
    const dialog = await screen.findByRole('dialog')
    expect(dialog.textContent).toContain('Target Workspace')
    fireEvent.click(screen.getByRole('button', { name: 'Cancel' }))
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull())
    expect(document.body.style.pointerEvents).not.toBe('none')
  })

  it('does nothing for a primary checkout where Delete Worktree is disabled', async () => {
    const primaryWorktree = makeWorktree({
      id: `${TEST_REPO.id}::/main`,
      repoId: TEST_REPO.id,
      isMainWorktree: true,
      displayName: 'Main Checkout'
    })
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [primaryWorktree] }
    })

    renderMenu(
      <WorktreeContextMenu worktree={primaryWorktree}>
        <div>Main Checkout</div>
      </WorktreeContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('Main Checkout'))
    fireEvent.keyDown(await screen.findByRole('menu'), deleteChord)
    await flushDeferredDelete()

    expect(screen.getByRole('menu')).toBeTruthy()
    expect(useAppStore.getState().activeModal).toBe('none')
  })

  it('honors unbound and remapped user keybindings', async () => {
    const worktree = makeWorktree({
      id: `${TEST_REPO.id}::/custom`,
      repoId: TEST_REPO.id,
      displayName: 'Custom Keybinding'
    })
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [worktree] },
      keybindings: { 'workspace.delete': [] }
    })

    renderMenu(
      <WorktreeContextMenu worktree={worktree}>
        <div>Custom Keybinding</div>
      </WorktreeContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('Custom Keybinding'))
    const menu = await screen.findByRole('menu')

    fireEvent.keyDown(menu, deleteChord)
    await flushDeferredDelete()
    expect(useAppStore.getState().activeModal).toBe('none')

    act(() => {
      useAppStore.setState({ keybindings: { 'workspace.delete': ['Mod+Alt+D'] } })
    })
    fireEvent.keyDown(menu, deleteChord)
    await flushDeferredDelete()
    expect(useAppStore.getState().activeModal).toBe('none')

    fireEvent.keyDown(
      menu,
      isMac
        ? { key: 'd', code: 'KeyD', metaKey: true, altKey: true }
        : { key: 'd', code: 'KeyD', ctrlKey: true, altKey: true }
    )
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await flushDeferredDelete()

    expect(useAppStore.getState().activeModal).toBe('delete-worktree')
    expect(useAppStore.getState().modalData.worktreeId).toBe(worktree.id)
  })

  it('ignores IME keyCode 229 and auto-repeat keydowns', async () => {
    const worktree = makeWorktree({
      id: `${TEST_REPO.id}::/ime`,
      repoId: TEST_REPO.id,
      displayName: 'IME Guard'
    })
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [worktree] }
    })

    renderMenu(
      <WorktreeContextMenu worktree={worktree}>
        <div>IME Guard</div>
      </WorktreeContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('IME Guard'))
    const menu = await screen.findByRole('menu')
    fireEvent.keyDown(menu, { ...deleteChord, keyCode: 229 })
    fireEvent.keyDown(menu, { ...deleteChord, repeat: true })
    await flushDeferredDelete()

    expect(screen.getByRole('menu')).toBeTruthy()
    expect(useAppStore.getState().activeModal).toBe('none')
  })

  it('ignores the shortcut while deletion is pending or when opened from an agent row', async () => {
    const worktree = makeWorktree({
      id: `${TEST_REPO.id}::/guarded`,
      repoId: TEST_REPO.id,
      displayName: 'Guarded Workspace'
    })
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [worktree] },
      deleteStateByWorktreeId: {
        [worktree.id]: {
          isDeleting: true,
          error: null,
          canForceDelete: false,
          forceDeleteReason: null
        }
      }
    })

    renderMenu(
      <WorktreeContextMenu worktree={worktree}>
        <div>
          <span>Guarded Workspace</span>
          <span data-workspace-agent-row="">Agent Row</span>
        </div>
      </WorktreeContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('Guarded Workspace'))
    const pendingMenu = await screen.findByRole('menu')
    fireEvent.keyDown(pendingMenu, deleteChord)
    await flushDeferredDelete()
    expect(useAppStore.getState().activeModal).toBe('none')
    fireEvent.keyDown(pendingMenu, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())

    act(() => {
      useAppStore.setState({ deleteStateByWorktreeId: {} })
    })
    fireEvent.contextMenu(screen.getByText('Agent Row'))
    fireEvent.keyDown(await screen.findByRole('menu'), deleteChord)
    await flushDeferredDelete()
    expect(useAppStore.getState().activeModal).toBe('none')
  })

  it('deletes only deletable worktrees when multi-selection right-clicks a primary checkout', async () => {
    const primaryWorktree = makeWorktree({
      id: `${TEST_REPO.id}::/main`,
      repoId: TEST_REPO.id,
      isMainWorktree: true,
      displayName: 'Main Checkout'
    })
    const featureWorktree = makeWorktree({
      id: `${TEST_REPO.id}::/feature`,
      repoId: TEST_REPO.id,
      instanceId: 'feature-instance',
      displayName: 'Feature Workspace'
    })
    useAppStore.setState({
      repos: [TEST_REPO],
      worktreesByRepo: { [TEST_REPO.id]: [primaryWorktree, featureWorktree] }
    })

    renderMenu(
      <WorktreeContextMenu
        worktree={primaryWorktree}
        selectedWorktrees={[primaryWorktree, featureWorktree]}
      >
        <div>Main Checkout</div>
      </WorktreeContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('Main Checkout'))
    const menu = await screen.findByRole('menu')
    const deleteItem = screen.getByRole('menuitem', { name: /^Delete 1 Workspace/ })
    expect(deleteItem.querySelector('[data-slot="dropdown-menu-shortcut"]')?.textContent).toMatch(
      /^(⌘⇧⌫|Ctrl\+⇧\+Backspace)$/
    )

    fireEvent.keyDown(menu, deleteChord)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await flushDeferredDelete()

    expect(useAppStore.getState().activeModal).toBe('delete-worktree')
    expect(useAppStore.getState().modalData.worktreeId).toBe(featureWorktree.id)
  })

  it('invokes folder workspace removal from the open context menu shortcut', async () => {
    const deleteFolderWorkspace = vi.fn(async () => true)
    const folderWorktree = makeWorktree({
      id: 'folder:notes-ws',
      repoId: 'folder-group:default',
      displayName: 'Notes Folder'
    })
    useAppStore.setState({
      folderWorkspaces: [
        {
          id: 'notes-ws',
          name: 'Notes Folder',
          folderPath: '/tmp/notes',
          projectGroupId: 'default',
          isArchived: false,
          isUnread: false,
          isPinned: false,
          sortOrder: 0,
          manualOrder: 0,
          lastActivityAt: 1,
          createdAt: 1,
          updatedAt: 1,
          comment: '',
          linkedTask: null
        }
      ],
      deleteFolderWorkspace
    })

    renderMenu(
      <WorktreeContextMenu worktree={folderWorktree}>
        <div>Notes Folder</div>
      </WorktreeContextMenu>
    )

    fireEvent.contextMenu(screen.getByText('Notes Folder'))
    fireEvent.keyDown(await screen.findByRole('menu'), deleteChord)
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    await flushDeferredDelete()

    expect(deleteFolderWorkspace).toHaveBeenCalledTimes(1)
    expect(deleteFolderWorkspace).toHaveBeenCalledWith('notes-ws', {})
  })
})
