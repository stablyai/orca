// @vitest-environment happy-dom
import { cleanup, render, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Worktree } from '../../../../shared/worktree/types'
import { AttachedWorktreeCards } from './AttachedWorktreeCards'

vi.mock('@/components/sidebar/workspace-card/surface/WorktreeCard', () => ({
  default: ({ worktree }: { worktree: Worktree }) => <span>{worktree.displayName}</span>
}))

afterEach(cleanup)

it('keeps the remote family mounted when the same-ID local family is removed', () => {
  const local = makeWorktree({
    id: 'repo::/tmp/wt',
    repoId: 'repo',
    hostId: 'local',
    displayName: 'Local copy'
  })
  const remote = { ...local, hostId: 'runtime:remote' as const, displayName: 'Remote copy' }
  const children = new Map<string, Worktree[]>()
  const { rerender } = render(
    <AttachedWorktreeCards
      roots={[local, remote]}
      lineageChildrenByParentIdentity={children}
      compactLine
    />
  )
  const remoteCard = screen.getByText('Remote copy')

  rerender(
    <AttachedWorktreeCards
      roots={[remote]}
      lineageChildrenByParentIdentity={children}
      compactLine
    />
  )

  expect(screen.getByText('Remote copy') === remoteCard).toBe(true)
})
