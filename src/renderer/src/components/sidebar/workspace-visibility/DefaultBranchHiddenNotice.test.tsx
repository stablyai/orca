// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DefaultBranchHiddenNotice } from './DefaultBranchHiddenNotice'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'

const LONG_BRANCH = 'release/2026-q4-platform-stabilization-0'

const repo = {
  id: 'project',
  path: '/home/project',
  displayName: 'Project',
  badgeColor: 'auto',
  addedAt: 1
}

function seedStore(
  overrides: {
    branch?: string
    hideDefaultBranchWorkspace?: boolean
    defaultBranchHiddenNoticeSeen?: boolean
    singleCheckout?: boolean
    persistedUIReady?: boolean
  } = {}
): void {
  const branch = overrides.branch ?? 'refs/heads/main'
  const worktrees = [
    makeWorktree({
      id: 'project::/main',
      repoId: repo.id,
      branch,
      isMainWorktree: true
    }),
    ...(overrides.singleCheckout
      ? []
      : [makeWorktree({ id: 'project::/feature', repoId: repo.id, branch: 'refs/heads/feature' })])
  ]
  useAppStore.setState({
    repos: [repo],
    worktreesByRepo: { [repo.id]: worktrees },
    persistedUIReady: overrides.persistedUIReady ?? true,
    hideDefaultBranchWorkspace: overrides.hideDefaultBranchWorkspace ?? true,
    defaultBranchHiddenNoticeSeen: overrides.defaultBranchHiddenNoticeSeen ?? false,
    workspaceOptionsHint: null
  })
}

describe('DefaultBranchHiddenNotice (Variation A)', () => {
  beforeEach(() => {
    vi.stubGlobal('api', {
      ui: { set: vi.fn().mockResolvedValue({}) }
    })
    seedStore()
  })

  afterEach(() => {
    vi.unstubAllGlobals()
    cleanup()
  })

  it('shows the stripped default branch name with hidden suffix, and respects visibility gates', () => {
    render(<DefaultBranchHiddenNotice />)
    const label = screen.getByTestId('default-branch-hidden-label')
    expect(label.textContent).toBe('mainhidden')
    expect(screen.getByRole('button', { name: 'Show' })).toBeTruthy()
    expect(screen.getByRole('button', { name: 'Dismiss' })).toBeTruthy()

    cleanup()
    seedStore({ hideDefaultBranchWorkspace: false })
    render(<DefaultBranchHiddenNotice />)
    expect(screen.queryByTestId('default-branch-hidden-notice')).toBeNull()

    cleanup()
    seedStore({ singleCheckout: true })
    render(<DefaultBranchHiddenNotice />)
    expect(screen.queryByTestId('default-branch-hidden-notice')).toBeNull()
  })

  it('supports Show -> Undo -> Show focus flow and keeps Filters restore working after Dismiss', () => {
    render(
      <aside>
        <button type="button">Options</button>
        <DefaultBranchHiddenNotice />
        <div role="listbox">
          <button type="button" data-testid="first-card">
            feature
          </button>
        </div>
      </aside>
    )

    const showBtn = screen.getByRole('button', { name: 'Show' })
    fireEvent.click(showBtn)

    expect(useAppStore.getState().hideDefaultBranchWorkspace).toBe(false)
    expect(useAppStore.getState().defaultBranchHiddenNoticeSeen).toBe(true)
    expect(useAppStore.getState().workspaceOptionsHint).toBe('default-branch-shown')
    expect(screen.getByTestId('default-branch-shown-confirmation').textContent).toContain(
      'Showing default branch'
    )
    const undoBtn = screen.getByRole('button', { name: 'Undo' })
    expect(document.activeElement).toBe(undoBtn)

    fireEvent.click(undoBtn)
    expect(useAppStore.getState().hideDefaultBranchWorkspace).toBe(true)
    expect(useAppStore.getState().workspaceOptionsHint).toBeNull()
    const restoredShowBtn = screen.getByRole('button', { name: 'Show' })
    expect(document.activeElement).toBe(restoredShowBtn)

    const dismissBtn = screen.getByRole('button', { name: 'Dismiss' })
    fireEvent.click(dismissBtn)
    expect(screen.queryByTestId('default-branch-hidden-notice')).toBeNull()
    expect(document.activeElement).toBe(screen.getByTestId('first-card'))

    // Workspace options > Filters still restores the hidden default branch after dismiss.
    useAppStore.getState().setHideDefaultBranchWorkspace(false)
    expect(useAppStore.getState().hideDefaultBranchWorkspace).toBe(false)
  })

  it('truncates only the 40-character branch name and never the hidden suffix', () => {
    seedStore({ branch: `refs/heads/${LONG_BRANCH}` })
    render(<DefaultBranchHiddenNotice />)
    const branchSpan = screen.getByTitle(LONG_BRANCH)
    expect(branchSpan.className).toContain('truncate')
    const hiddenSuffix = screen.getByText('hidden')
    expect(hiddenSuffix.className).toContain('whitespace-nowrap')
    expect(hiddenSuffix.className).toContain('shrink-0')
  })
})
