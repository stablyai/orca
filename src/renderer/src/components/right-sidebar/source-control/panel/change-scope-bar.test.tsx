// @vitest-environment happy-dom
import { useState } from 'react'
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import type { GitHistoryResult } from '../../../../../../shared/git/history/git-history-types'
import type { GitBranchCompareSummary } from '../../../../../../shared/git/diff/git-diff-compare-types'

vi.mock('@/i18n/i18n', () => ({
  getIntlLocale: () => 'en-US',
  translate: (_key: string, fallback: string, values?: Record<string, unknown>) => {
    const template =
      values?.count === 1 && typeof values.defaultValue_one === 'string'
        ? values.defaultValue_one
        : fallback
    return template.replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(values?.[name] ?? ''))
  }
}))
vi.mock('@/lib/source-control/graph/git-graph-tab', () => ({ openGitGraph: vi.fn() }))

import { SourceControlChangeScopeBar } from './change-scope-bar'
import { ALL_CHANGES_SCOPE, type SourceControlChangeScope } from './change-scope'
import type { SourceControlPanelReadyProps } from './panel-props'
import type { GitHistoryPanelState } from '../sync/use-git-history'

const COMMIT = {
  id: '191266b0000000000000000000000000000000000',
  displayId: '191266b',
  parentIds: [],
  subject: 'Retire PR recovery epochs',
  message: 'Retire PR recovery epochs',
  author: 'Jinjing',
  timestamp: 1_763_000_000_000
}

const PAGE: GitHistoryResult = {
  items: [COMMIT],
  currentRef: { id: 'refs/heads/feature', name: 'feature', revision: 'h1' },
  branch: {
    baseRef: { id: 'refs/remotes/origin/main', name: 'origin/main', revision: 'b1' },
    ahead: 1,
    behind: 0,
    unpushed: 1
  },
  hasIncomingChanges: false,
  hasOutgoingChanges: false,
  hasMore: false,
  limit: 50
}

const READY: GitBranchCompareSummary = {
  baseRef: 'origin/main',
  baseOid: 'b1',
  compareRef: 'feature',
  headOid: 'h1',
  mergeBase: 'm1',
  changedFiles: 1,
  commitsAhead: 1,
  status: 'ready'
}

afterEach(cleanup)

type ScopeRow = { path: string; status: string; added?: number; removed?: number }

function renderBar({
  summary = READY,
  history = { status: 'ready', result: PAGE },
  initialScope = ALL_CHANGES_SCOPE,
  entries = [{ path: 'a.ts', status: 'modified', added: 1, removed: 1 }],
  branchEntries = [{ path: 'b.ts', status: 'modified', added: 4, removed: 1 }]
}: {
  summary?: GitBranchCompareSummary | null
  history?: GitHistoryPanelState
  initialScope?: SourceControlChangeScope
  entries?: ScopeRow[]
  branchEntries?: ScopeRow[]
} = {}) {
  const calls = {
    openAllDiffs: vi.fn(),
    openHistoryCommitDiff: vi.fn(async () => {}),
    refreshGitHistory: vi.fn(async () => {})
  }
  function Harness() {
    const [changeScope, setChangeScope] = useState(initialScope)
    const [menuOpen, setMenuOpen] = useState(false)
    const model = {
      branchEntries,
      branchLineTotal: null,
      branchSummary: summary,
      changeScope,
      changeScopeMenuOpen: menuOpen,
      commitScopeFiles:
        changeScope.kind === 'commit'
          ? {
              commitId: changeScope.commit.id,
              status: 'ready',
              entries: [{ path: 'c.ts', status: 'modified', added: 2, removed: 0 }]
            }
          : null,
      compareBaseRef: 'origin/main',
      entries,
      gitHistoryContextKey: 'history-context',
      gitHistoryState: history,
      resolveSplitTargetGroupId: () => undefined,
      setBaseRefDialogOpen: vi.fn(),
      setChangeScope,
      setChangeScopeMenuOpen: setMenuOpen,
      ...calls
    }
    // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the bar reads only the fields above.
    const props = {
      currentWorktreeId: 'wt-1',
      worktreePath: '/repo',
      model
    } as unknown as SourceControlPanelReadyProps
    return <SourceControlChangeScopeBar {...props} graphSupported />
  }
  render(
    <TooltipProvider>
      <Harness />
    </TooltipProvider>
  )
  return calls
}

function openMenu(): void {
  fireEvent.pointerDown(screen.getByTestId('source-control-change-scope-trigger'), {
    button: 0,
    ctrlKey: false,
    pointerType: 'mouse'
  })
}

describe('SourceControlChangeScopeBar menu', () => {
  it('supports keyboard entry, typing and exit through the commit filter', async () => {
    renderBar({
      summary: { ...READY, commitsAhead: 12 },
      history: {
        status: 'ready',
        result: {
          ...PAGE,
          branch: { ...PAGE.branch!, ahead: 12, unpushed: 12 },
          items: Array.from({ length: 12 }, (_, index) => ({
            ...COMMIT,
            id: `commit-${index}`,
            subject: `Change ${index + 1}`
          }))
        }
      }
    })
    const trigger = screen.getByTestId('source-control-change-scope-trigger')
    fireEvent.keyDown(trigger, { key: 'ArrowDown' })
    const all = await screen.findByRole('menuitemradio', { name: /All commits/ })
    await waitFor(() => expect(document.activeElement).toBe(all))
    const filter = screen.getByRole('textbox', { name: 'Filter commits' })
    fireEvent.keyDown(all, { key: 'ArrowDown' })
    await waitFor(() => expect(document.activeElement).toBe(filter))
    fireEvent.keyDown(filter, { key: 'C' })
    fireEvent.change(filter, { target: { value: 'Change 12' } })
    expect(document.activeElement).toBe(filter)
    expect(screen.queryByRole('menuitemradio', { name: /^Change 1\b/ })).toBeNull()
    const commit = screen.getByRole('menuitemradio', { name: /^Change 12/ })
    fireEvent.keyDown(filter, { key: 'ArrowDown' })
    await waitFor(() => expect(document.activeElement).toBe(commit))
    fireEvent.keyDown(commit, { key: 'ArrowUp' })
    await waitFor(() => expect(document.activeElement).toBe(filter))
    fireEvent.keyDown(filter, { key: 'ArrowUp' })
    await waitFor(() => expect(document.activeElement).toBe(all))
    fireEvent.keyDown(all, { key: 'ArrowDown' })
    await waitFor(() => expect(document.activeElement).toBe(filter))
    fireEvent.keyDown(filter, { key: 'Escape' })
    await waitFor(() => expect(screen.queryByRole('menu')).toBeNull())
    expect(document.activeElement).toBe(trigger)

    openMenu()
    const reopenedFilter = await screen.findByRole<HTMLInputElement>('textbox', {
      name: 'Filter commits'
    })
    expect(reopenedFilter.value).toBe('')
  })

  it('retries a failed refresh even when cached history remains available', async () => {
    const calls = renderBar({ history: { status: 'error', error: 'offline', result: PAGE } })
    openMenu()
    fireEvent.click(await screen.findByRole('menuitem', { name: 'Retry' }))
    expect(calls.refreshGitHistory).toHaveBeenCalledWith({ wakeWslDistro: true })
  })
})
