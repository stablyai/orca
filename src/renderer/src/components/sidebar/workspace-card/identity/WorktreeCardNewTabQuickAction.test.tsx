// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { WorktreeCardController } from '../controller/use-worktree-card-controller'
import { WorktreeCardNewTabQuickAction } from './WorktreeCardNewTabQuickAction'

// Stands in for menu rows that close the menu through the shell setter, e.g. after opening an entry.
vi.mock('./SidebarWorktreeNewTabMenuContent', () => ({
  SidebarWorktreeNewTabMenuContent: ({
    createMenu
  }: {
    createMenu: { setNewTabMenuOpen: (open: boolean) => void }
  }) => (
    <button type="button" onClick={() => createMenu.setNewTabMenuOpen(false)}>
      Close from shell
    </button>
  )
}))
vi.mock('@/components/tab-bar/create-menu/tab-bar-new-tab-menu-preload', () => ({
  warmTabBarNewTabMenu: vi.fn()
}))

function renderQuickAction(reportNewTabMenuOpen: (open: boolean) => void) {
  const cardFields: unknown = {
    worktree: { id: 'repo-1::/wt/a', repoId: 'repo-1' },
    repo: undefined,
    isActive: false,
    detailsHoverControl: { setNewTabMenuOpen: reportNewTabMenuOpen }
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the quick action reads only these fields until a menu item runs, and the menu body is mocked.
  const card = cardFields as WorktreeCardController
  return render(
    <TooltipProvider>
      <WorktreeCardNewTabQuickAction card={card} />
    </TooltipProvider>
  )
}

describe('WorktreeCardNewTabQuickAction', () => {
  afterEach(() => {
    cleanup()
  })

  it('reports a close made through the create-menu shell setter, bypassing onOpenChange', async () => {
    const report = vi.fn()
    renderQuickAction(report)
    const trigger = screen.getByRole('button', { name: 'New tab' })

    fireEvent.pointerDown(trigger, { button: 0, ctrlKey: false })
    await waitFor(() => expect(report).toHaveBeenLastCalledWith(true))

    const shellClose = await screen.findByRole('button', { name: 'Close from shell' })
    act(() => {
      fireEvent.click(shellClose)
    })
    await waitFor(() => expect(trigger.getAttribute('data-state')).toBe('closed'))
    expect(report).toHaveBeenLastCalledWith(false)
  })

  it('clears the reported open state on unmount', async () => {
    const report = vi.fn()
    const { unmount } = renderQuickAction(report)
    fireEvent.pointerDown(screen.getByRole('button', { name: 'New tab' }), {
      button: 0,
      ctrlKey: false
    })
    await waitFor(() => expect(report).toHaveBeenLastCalledWith(true))

    unmount()
    expect(report).toHaveBeenLastCalledWith(false)
  })
})
