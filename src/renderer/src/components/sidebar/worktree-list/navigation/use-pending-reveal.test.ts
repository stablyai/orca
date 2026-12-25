// @vitest-environment happy-dom
import { renderHook } from '@testing-library/react'
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import type { Worktree } from '../../../../../../shared/worktree/types'
import { planBotsRevealTarget } from '@/components/bots/sidebar/bots-sidebar-reveal-dom'
import { BOTS_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { usePendingSidebarReveal } from './use-pending-reveal'

const initial = useAppStore.getState()
afterEach(() => useAppStore.setState(initial, true))

/** The headings a reveal of a workspace in a folded project opens. */
function opened(keepFolds: boolean): string[] {
  const id = 'api::/a'
  useAppStore.getState().revealWorktreeInSidebar(id, { keepFolds })
  const toggled: string[] = []
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: a reveal reads only these fields.
  const worktree = { id, repoId: 'api', hostId: 'local', displayName: 'a' } as Worktree
  const repo = { id: 'api', path: '/api', displayName: 'api', badgeColor: '', addedAt: 0 }
  const args = {
    pendingRevealWorktree: useAppStore.getState().pendingRevealWorktree,
    pendingRevealSidebarRow: null,
    renderRows: [],
    scrollRef: { current: null },
    worktrees: [worktree],
    folderWorkspaces: [],
    repoMap: new Map([['api', repo]]),
    worktreeMap: new Map([[id, worktree]]),
    worktreeLineageById: {},
    collapsedGroups: new Set(['project:repo:api', 'repo:api']),
    toggleGroup: (key: string) => toggled.push(key),
    groupBy: 'repo',
    defaultHostId: 'local',
    workspaceStatuses: [],
    projectGroups: [],
    schedulePendingRevealFrame: () => {},
    cancelPendingRevealFrames: () => {}
  }
  // oxlint-disable-next-line typescript/consistent-type-assertions -- SAFETY: the rest is read only once the row is listed.
  renderHook(() => usePendingSidebarReveal(args as never)).unmount()
  return toggled
}

it('opens the headings above a workspace opened by hand, but none for one that just moved in', () => {
  expect(opened(false)).toHaveLength(1)
  expect(opened(true)).toEqual([])
})

it('opens Bots for a bot opened by hand, but not for one that just moved in', () => {
  const target = { section: 'bots', entryKey: 'local/crew', hostDown: false } as const
  expect([...planBotsRevealTarget(target, []).toUnfold]).toEqual([BOTS_GROUP_KEY])
  expect([...planBotsRevealTarget(target, [], undefined, true).toUnfold]).toEqual([])
})
