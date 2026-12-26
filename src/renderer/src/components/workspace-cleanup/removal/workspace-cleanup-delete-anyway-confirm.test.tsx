// @vitest-environment happy-dom
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { TooltipProvider } from '@/components/ui/tooltip'
import { useAppStore } from '@/store'
import {
  FACET_NOW,
  makeFacetCandidate as makeCandidate
} from '../query/workspace-cleanup-facet.test.fixture'
import { CandidateRow } from '../candidate-list/workspace-cleanup-candidate-row'
import WorkspaceCleanupDialog from '../WorkspaceCleanupDialog'
import { buildWorkspaceCleanupPickRows } from '../browse/workspace-cleanup-presets'
import { useWorkspaceCleanupRunStore } from './run/workspace-cleanup-run-store'

beforeEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
  useWorkspaceCleanupRunStore.setState({ run: null })
  vi.stubGlobal('api', { workspaceCleanup: {} })
})

afterEach(() => {
  cleanup()
  vi.unstubAllGlobals()
})

const noop = (): void => {}
const candidate = makeCandidate({
  worktreeId: 'repo-1::/repo/flaky',
  path: '/repo/flaky',
  displayName: 'flaky-login',
  executionHostId: 'ssh:workbench-lab'
})
const failure = {
  worktreeId: candidate.worktreeId,
  executionHostId: candidate.executionHostId,
  displayName: candidate.displayName,
  message: 'Git status could not be verified.',
  canDeleteAnyway: true
}

function renderCleanupDialog() {
  const row = { ...candidate, executionHostId: 'local' as const }
  const scan = { candidates: [row], scannedAt: FACET_NOW, errors: [] }
  const removeWorkspaceCleanupCandidates = vi.fn(async () => ({
    removedIds: [],
    removedIdentities: [],
    failures: [{ ...failure, executionHostId: row.executionHostId }]
  }))
  useAppStore.setState({
    activeModal: 'workspace-cleanup',
    workspaceCleanupScan: scan,
    hydrateWorkspaceCleanupFromCache: async () => false,
    scanWorkspaceCleanup: async () => scan,
    removeWorkspaceCleanupCandidates
  })
  render(
    <TooltipProvider>
      <WorkspaceCleanupDialog />
    </TooltipProvider>
  )
  return { row, scan, removeWorkspaceCleanupCandidates }
}

function expectConfirmationBeforeDelete(onDeleteAnyway: ReturnType<typeof vi.fn>): void {
  fireEvent.click(screen.getByRole('button', { name: 'Delete anyway' }))
  // Opening the action deletes nothing; it asks first and names the workspace.
  expect(onDeleteAnyway).not.toHaveBeenCalled()
  const dialog = screen.getByRole('dialog')
  expect(dialog.textContent).toContain('flaky-login')
  expect(dialog.textContent).toContain('workbench-lab')
  fireEvent.click(screen.getByRole('button', { name: 'Delete permanently' }))
  expect(onDeleteAnyway).toHaveBeenCalledTimes(1)
  expect(onDeleteAnyway).toHaveBeenCalledWith(candidate)
}

describe('Delete anyway confirmation', () => {
  it('asks before a Browse row deletes anyway', () => {
    const onDeleteAnyway = vi.fn()
    render(
      <TooltipProvider>
        <CandidateRow
          row={buildWorkspaceCleanupPickRows([candidate], FACET_NOW)[0]}
          now={FACET_NOW}
          failure={failure}
          selected={false}
          onToggleSelected={noop}
          onDeleteAnyway={onDeleteAnyway}
        />
      </TooltipProvider>
    )
    expectConfirmationBeforeDelete(onDeleteAnyway)
  })
})

describe('Back from confirmation', () => {
  it('disables the confirm and deletes nothing when the picked row vanishes', async () => {
    const { scan, removeWorkspaceCleanupCandidates } = renderCleanupDialog()
    fireEvent.click(screen.getByRole('checkbox', { name: /^Select flaky-login/ }))
    fireEvent.click(screen.getByRole('button', { name: 'Delete 1' }))
    expect(screen.getByRole('button', { name: 'Delete permanently' })).toHaveProperty(
      'disabled',
      false
    )
    act(() => useAppStore.setState({ workspaceCleanupScan: { ...scan, candidates: [] } }))
    expect(screen.getByRole('button', { name: 'Delete permanently' })).toHaveProperty(
      'disabled',
      true
    )
    fireEvent.click(screen.getByRole('button', { name: 'Back' }))
    await waitFor(() =>
      expect(document.activeElement).toBe(
        screen.getByRole('textbox', { name: 'Search workspaces' })
      )
    )
    expect(removeWorkspaceCleanupCandidates).not.toHaveBeenCalled()
  })
})
