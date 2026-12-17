// @vitest-environment happy-dom
import { isValidElement, type ReactNode } from 'react'
import { cleanup, fireEvent, render, screen } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { toast } from 'sonner'
import {
  MAX_FAILURE_ROWS,
  showWorkspaceCleanupRemovalResultToasts
} from './workspace-cleanup-removal-toasts'

vi.mock('sonner', () => ({
  toast: { info: vi.fn(), error: vi.fn(), warning: vi.fn(), custom: vi.fn() }
}))
vi.mock('../../../sidebar/workspace-actions/deletion/preserved-branch-batch-toast', () => ({
  showPreservedBranchBatchToast: vi.fn()
}))

beforeEach(() => {
  vi.clearAllMocks()
})

afterEach(() => {
  cleanup()
})

function renderToastCall(call: Parameters<typeof toast.error>): void {
  const [rawTitle, options] = call
  const title: ReactNode = typeof rawTitle === 'function' ? rawTitle() : rawTitle
  const rawDescription = options?.description
  const description: ReactNode =
    typeof rawDescription === 'function'
      ? rawDescription()
      : isValidElement(rawDescription) || typeof rawDescription === 'string'
        ? rawDescription
        : null
  render(
    <div>
      <div data-testid="toast-title">{title}</div>
      <div data-testid="toast-description">{description}</div>
    </div>
  )
}

describe('showWorkspaceCleanupRemovalResultToasts', () => {
  it('shows an info toast for kept replacement folders and caps visible rows', () => {
    showWorkspaceCleanupRemovalResultToasts({
      removedIds: ['repo::/a'],
      removedIdentities: ['local:repo::/a'],
      failures: [],
      keptReplacementFolders: [
        { worktreeId: 'repo::/k1', displayName: 'feat/oauth-pkce' },
        { worktreeId: 'repo::/k2', displayName: 'chore/lint-rules' },
        { worktreeId: 'repo::/k3', displayName: 'fix/retry-backoff' },
        { worktreeId: 'repo::/k4', displayName: 'docs/api-guide' }
      ]
    })

    expect(toast.error).not.toHaveBeenCalled()
    expect(toast.info).toHaveBeenCalledTimes(1)
    renderToastCall(vi.mocked(toast.info).mock.calls[0])

    expect(screen.getByTestId('toast-title').textContent).toBe('4 folders kept for new checkouts')
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(MAX_FAILURE_ROWS)
    expect(items[0].querySelector('bdi')?.textContent).toBe('feat/oauth-pkce')
    expect(items[0].querySelector('bdi')?.getAttribute('title')).toBe('feat/oauth-pkce')
    expect(screen.getByText('+1 more')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull()
  })

  it('names the workspace in the title for a single failure and keeps raw ANSI stderr behind Details', () => {
    const rawStderr =
      '\u001b[31mfatal:\u001b[0m \u001b]8;;https://example.invalid\u0007EBUSY\u001b]8;;\u0007: resource busy'
    showWorkspaceCleanupRemovalResultToasts({
      removedIds: [],
      removedIdentities: [],
      failures: [
        {
          worktreeId: 'repo::/f1',
          displayName: 'feat/native-pty-bridge',
          message: rawStderr,
          rawError: rawStderr
        }
      ]
    })

    expect(toast.info).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledTimes(1)
    renderToastCall(vi.mocked(toast.error).mock.calls[0])

    expect(screen.getByTestId('toast-title').textContent).toBe(
      'Couldn\'t remove "\u2068feat/nativ…ty-bridge\u2069"'
    )
    const description = screen.getByTestId('toast-description')
    expect(description.textContent).toContain('Removal failed')
    expect(description.textContent).not.toContain('EBUSY')
    expect(screen.queryAllByRole('listitem')).toHaveLength(0)

    const detailsButton = screen.getByRole('button', { name: 'Details' })
    expect(detailsButton.getAttribute('aria-expanded')).toBe('false')
    expect(detailsButton.getAttribute('aria-controls')).toBeNull()
    expect(detailsButton.getAttribute('data-variant')).toBe('ghost-muted-disclosure')

    detailsButton.focus()
    fireEvent.click(detailsButton)

    expect(detailsButton.getAttribute('aria-expanded')).toBe('true')
    expect(document.activeElement).toBe(detailsButton)
    const panelId = detailsButton.getAttribute('aria-controls')
    expect(panelId).toBeTruthy()
    const pre = document.getElementById(panelId!)
    expect(pre?.tagName).toBe('PRE')
    expect(pre?.getAttribute('dir')).toBe('ltr')
    expect(pre?.tabIndex).toBe(0)
    expect(pre?.textContent).toBe('\u2068feat/native-pty-bridge\u2069\nfatal: EBUSY: resource busy')
  })

  it('middle-truncates long single-failure names in the title while keeping the full name in the title attribute', () => {
    const longName = 'feat/workspace-cleanup-replacement-checkout-folder-preservation-guard'
    showWorkspaceCleanupRemovalResultToasts({
      removedIds: [],
      removedIdentities: [],
      failures: [
        {
          worktreeId: 'repo::/long',
          displayName: longName,
          reasonCode: 'nested-workspace-failed',
          message: 'Skipped because a nested workspace could not be removed.'
        }
      ]
    })

    renderToastCall(vi.mocked(toast.error).mock.calls[0])
    const titleSpan = screen.getByTestId('toast-title').querySelector('span')
    expect(titleSpan?.textContent).toBe('Couldn\'t remove "\u2068feat/works…ion-guard\u2069"')
    expect(titleSpan?.getAttribute('title')).toBe(`Couldn't remove "\u2068${longName}\u2069"`)
  })

  it('counts wide CJK characters as 2 columns against the 20-column single-title budget', () => {
    const cjkName = '日本語ブランチ名の長いワークスペース確認用'
    showWorkspaceCleanupRemovalResultToasts({
      removedIds: [],
      removedIdentities: [],
      failures: [
        {
          worktreeId: 'repo::/cjk',
          displayName: cjkName,
          reasonCode: 'locked-by-git',
          message: 'Locked by Git'
        }
      ]
    })

    renderToastCall(vi.mocked(toast.error).mock.calls[0])
    const titleSpan = screen.getByTestId('toast-title').querySelector('span')
    expect(titleSpan?.textContent).toBe('Couldn\'t remove "\u2068日本語ブラ…ス確認用\u2069"')
    expect(titleSpan?.getAttribute('title')).toBe(`Couldn't remove "\u2068${cjkName}\u2069"`)
  })

  it('caps mixed batches at 3 failure rows, appends +N more and quiet kept note, and never joins with "; "', () => {
    showWorkspaceCleanupRemovalResultToasts({
      removedIds: [],
      removedIdentities: [],
      failures: [
        {
          worktreeId: 'repo::/e1',
          displayName: 'fix/retry-backoff',
          message: 'fatal: contains modified or untracked files',
          rawError: 'fatal: contains modified or untracked files'
        },
        {
          worktreeId: 'repo::/e2',
          displayName: 'feat/billing-webhooks',
          reasonCode: 'agent-running',
          message: 'An agent is running in this workspace.'
        },
        {
          worktreeId: 'repo::/e3',
          displayName: 'refactor/sqlite-pool',
          message: "fatal: '/tmp/wt' is locked; use 'git worktree unlock'",
          rawError: "fatal: '/tmp/wt' is locked; use 'git worktree unlock'"
        },
        {
          worktreeId: 'repo::/e4',
          displayName: 'docs/api-guide',
          reasonCode: 'git-status-unavailable',
          message: 'git status failed'
        },
        {
          worktreeId: 'repo::/e5',
          displayName: 'feat/audit-export',
          reasonCode: 'changed-since-confirmation',
          message: 'Workspace changed after confirmation.'
        },
        {
          worktreeId: 'repo::/e6',
          displayName: 'fix/ssh-reconnect',
          message: 'Error: EBUSY',
          rawError: 'Error: EBUSY'
        }
      ],
      keptReplacementFolders: [
        { worktreeId: 'repo::/k1', displayName: 'feat/oauth-pkce' },
        { worktreeId: 'repo::/k2', displayName: 'chore/lint-rules' }
      ]
    })

    expect(toast.info).not.toHaveBeenCalled()
    expect(toast.error).toHaveBeenCalledTimes(1)
    renderToastCall(vi.mocked(toast.error).mock.calls[0])

    expect(screen.getByTestId('toast-title').textContent).toBe("Couldn't remove 6 workspaces")
    const items = screen.getAllByRole('listitem')
    expect(items).toHaveLength(MAX_FAILURE_ROWS)
    expect(items[0].textContent).toContain('fix/retry-backoff')
    expect(items[0].textContent).toContain('Uncommitted changes')
    expect(items[1].textContent).toContain('feat/billing-webhooks')
    expect(items[1].textContent).toContain('Agent is running')
    expect(items[2].textContent).toContain('refactor/sqlite-pool')
    expect(items[2].textContent).toContain('Locked by Git')
    expect(screen.getByText('+3 more')).toBeTruthy()
    expect(screen.getByText('2 folders kept for new checkouts')).toBeTruthy()
    expect(screen.getByTestId('toast-description').textContent).not.toContain('; ')
  })

  it('omits Details when only clean preflight failures are reported', () => {
    showWorkspaceCleanupRemovalResultToasts({
      removedIds: [],
      removedIdentities: [],
      failures: [
        {
          worktreeId: 'repo::/m1',
          displayName: 'chore/stale-branch',
          reasonCode: 'workspace-missing',
          message: 'Workspace no longer exists.'
        }
      ]
    })

    renderToastCall(vi.mocked(toast.error).mock.calls[0])
    expect(screen.getByText('Workspace no longer exists')).toBeTruthy()
    expect(screen.queryByRole('button', { name: 'Details' })).toBeNull()
  })
})
