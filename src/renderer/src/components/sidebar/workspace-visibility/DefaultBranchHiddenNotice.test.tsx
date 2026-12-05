// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react'
import { DefaultBranchHiddenNotice } from './DefaultBranchHiddenNotice'
import { useAppStore } from '@/store/index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { ALL_EXECUTION_HOSTS_SCOPE } from '../../../../../shared/execution-host/execution-host'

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
    hideCliCreatedWorkspaces: false,
    showSleepingWorkspaces: true,
    visibleWorkspaceHostIds: null,
    workspaceHostScope: ALL_EXECUTION_HOSTS_SCOPE,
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

  it('hides the notice when the only sibling is filtered out and shows it when filters change (R3)', () => {
    useAppStore.setState({
      repos: [repo],
      worktreesByRepo: {
        [repo.id]: [
          makeWorktree({
            id: 'project::/main',
            repoId: repo.id,
            branch: 'refs/heads/main',
            isMainWorktree: true
          }),
          makeWorktree({
            id: 'project::/cli-sibling',
            repoId: repo.id,
            branch: 'refs/heads/cli-branch',
            cliProvenance: { kind: 'created-by-cli', createdAt: 1 }
          })
        ]
      },
      persistedUIReady: true,
      hideDefaultBranchWorkspace: true,
      defaultBranchHiddenNoticeSeen: false,
      hideCliCreatedWorkspaces: true
    })

    render(<DefaultBranchHiddenNotice />)
    // The only sibling is hidden by the CLI filter, so the sibling floor keeps main visible -> no notice.
    expect(screen.queryByTestId('default-branch-hidden-notice')).toBeNull()

    // Turning the CLI filter off makes the sibling visible, so main is now hidden -> notice appears.
    act(() => {
      useAppStore.setState({ hideCliCreatedWorkspaces: false })
    })
    expect(screen.getByTestId('default-branch-hidden-label').textContent).toBe('mainhidden')
  })

  it('resolves remote-host repo copies through the production visibility predicate (R3)', () => {
    const remoteRepo = {
      ...repo,
      id: 'remote-project',
      executionHostId: 'runtime:server' as const
    }
    // Worktrees omit hostId so host resolution must inherit remoteRepo.hostId, not assume local.
    useAppStore.setState({
      repos: [remoteRepo],
      worktreesByRepo: {
        [remoteRepo.id]: [
          makeWorktree({
            id: 'remote-project::/main',
            repoId: remoteRepo.id,
            branch: 'refs/heads/main',
            isMainWorktree: true
          }),
          makeWorktree({
            id: 'remote-project::/feature',
            repoId: remoteRepo.id,
            branch: 'refs/heads/feature'
          })
        ]
      },
      persistedUIReady: true,
      hideDefaultBranchWorkspace: true,
      defaultBranchHiddenNoticeSeen: false,
      visibleWorkspaceHostIds: ['local']
    })

    render(<DefaultBranchHiddenNotice />)
    // Local-only host filter hides the remote repo completely; notice must not falsely assume local.
    expect(screen.queryByTestId('default-branch-hidden-notice')).toBeNull()

    // Switching to the remote host reveals the remote copy's sibling, so its main is hidden -> notice appears.
    act(() => {
      useAppStore.setState({ visibleWorkspaceHostIds: ['runtime:server'] })
    })
    expect(screen.getByTestId('default-branch-hidden-label').textContent).toBe('mainhidden')
  })
})
