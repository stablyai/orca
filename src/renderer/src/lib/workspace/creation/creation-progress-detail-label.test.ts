import { describe, expect, it } from 'vitest'
import { getCreationProgressLabel } from './creation-progress-detail-label'
import { makeVisiblePendingWorktreeCreation } from './pending-worktree-creation.test-fixture'

const t = (_key: string, fallback: string, values?: Record<string, unknown>): string =>
  values ? fallback.replace('{{percent}}', String(values.percent)) : fallback

describe('getCreationProgressLabel with a step detail', () => {
  it('shows the detail main reports while the workspace is created', () => {
    const entry = { ...makeVisiblePendingWorktreeCreation('c1'), progressDetail: 'Syncing copy…' }
    expect(getCreationProgressLabel(entry, t)).toBe('Syncing copy…')
  })

  it('keeps checkout progress ahead of the detail', () => {
    const entry = {
      ...makeVisiblePendingWorktreeCreation('c1'),
      progressDetail: 'Syncing copy…',
      checkoutProgress: { percent: 42, completed: 420, total: 1_000 }
    }
    expect(getCreationProgressLabel(entry, t)).toBe('Checking out files… 42%')
  })

  it('ignores the detail outside the creating phase', () => {
    const entry = {
      ...makeVisiblePendingWorktreeCreation('c1'),
      phase: 'preparing' as const,
      progressDetail: 'Syncing copy…'
    }
    expect(getCreationProgressLabel(entry, t)).toBe('Preparing workspace…')
  })

  it('falls back to the upstream label without a detail', () => {
    expect(getCreationProgressLabel(makeVisiblePendingWorktreeCreation('c1'), t)).toBe(
      'Creating worktree…'
    )
  })
})
