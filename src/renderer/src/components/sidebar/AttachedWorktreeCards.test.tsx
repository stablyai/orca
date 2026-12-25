// @vitest-environment happy-dom
import { act, cleanup, render, renderHook, screen } from '@testing-library/react'
import { afterEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { makeBot } from '@/components/automations/automations-page-fixtures'
import { useBotsActiveHome } from '@/components/bots/sidebar/ordering/bots-keyboard-cycle-publication'
import {
  readSidebarCycleOrigin,
  setSidebarKeyboardPreview
} from './worktree-list/navigation/sidebar-keyboard-cycle-state'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Worktree } from '../../../../shared/worktree/types'
import type { WorktreeCardProps } from './workspace-card/controller/worktree-card-model'
import { AttachedWorktreeCards } from './AttachedWorktreeCards'

vi.mock('@/components/sidebar/workspace-card/surface/WorktreeCard', () => ({
  default: ({ worktree, isActive, lineageChildren }: WorktreeCardProps) => (
    <>
      <span aria-current={isActive}>{worktree.displayName}</span>
      {lineageChildren}
    </>
  )
}))

afterEach(() => {
  cleanup()
  setSidebarKeyboardPreview(null)
})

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

it('highlights a descendant SSH line through its runtime owner only in compact mode', () => {
  const root = makeWorktree({ id: 'root', repoId: 'repo', hostId: 'local' })
  const child = makeWorktree({
    id: 'child',
    repoId: 'repo',
    hostId: 'ssh:box',
    runtimeOwnerEnvironmentId: 'remote',
    displayName: 'Child'
  })
  const props = {
    roots: [root],
    lineageChildrenByParentIdentity: new Map([['local|root', [child]]])
  }
  const { rerender } = render(<AttachedWorktreeCards {...props} compactLine />)
  const from = readSidebarCycleOrigin(useAppStore.getState())
  act(() =>
    setSidebarKeyboardPreview({ worktreeId: 'child', executionHostId: 'runtime:remote', from })
  )
  expect(screen.getByText('Child').getAttribute('aria-current')).toBe('true')
  rerender(<AttachedWorktreeCards {...props} />)
  expect(screen.getByText('Child').getAttribute('aria-current')).toBe('false')
})

it('matches Projects aliases by home and host and restores selection on stale previews', () => {
  const bot = makeBot()
  const entries = [{ kind: 'bot' as const, id: 'bot', bot, home: { id: 'a' } }]
  const { result } = renderHook(() => useBotsActiveHome('folder:a', entries))
  const from = readSidebarCycleOrigin(useAppStore.getState())
  const target = { worktreeId: 'folder:a', executionHostId: 'local' as const, from }
  act(() => setSidebarKeyboardPreview(target))
  expect(result.current.isActiveHome(bot, 'a')).toBe(true)
  act(() => setSidebarKeyboardPreview({ ...target, executionHostId: 'runtime:other' }))
  expect(result.current.isActiveHome(bot, 'a')).toBe(false)
  act(() => setSidebarKeyboardPreview({ ...target, worktreeId: 'other' }))
  expect(result.current.isActiveHome(bot, 'a')).toBe(false)
  act(() => setSidebarKeyboardPreview({ ...target, from: { ...from, worktreeId: 'stale' } }))
  expect(result.current.keyboardPreview).toBeNull()
  expect(result.current.isActiveHome(bot, 'a')).toBe(true)
})
