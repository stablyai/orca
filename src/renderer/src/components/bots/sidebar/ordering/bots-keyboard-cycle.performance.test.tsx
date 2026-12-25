// @vitest-environment happy-dom
// #65205 made a cold step copy every group per bot and held steps redraw unrelated bot rows.
import { act, cleanup, render, renderHook } from '@testing-library/react'
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { useAppStore } from '@/store'
import { resolveQualifiedIndexedFolderWorkspace } from '@/store/folder-workspaces/folder-workspace-record-index'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { AttachedWorktreeCards } from '@/components/sidebar/AttachedWorktreeCards'
import {
  readSidebarCycleOrigin,
  setSidebarKeyboardPreview
} from '@/components/sidebar/worktree-list/navigation/sidebar-keyboard-cycle-state'
import { useBotsActiveHome } from './bots-keyboard-cycle-publication'

const card = vi.hoisted(() => vi.fn(() => null))
vi.mock('@/components/sidebar/workspace-card/surface/WorktreeCard', () => ({ default: card }))

beforeEach(() => {
  vi.useFakeTimers()
})

afterEach(() => {
  cleanup()
  setSidebarKeyboardPreview(null)
  vi.useRealTimers()
})

it('indexes groups once for cold home lookups and reuses them on repeat', () => {
  let reads = 0
  const projectGroups = Array.from({ length: 20 }, (_, i) => ({
    get id() {
      reads++
      return String(i)
    },
    parentGroupId: null
  }))
  const folderWorkspaces = Array.from({ length: 20 }, (_, i) => ({
    id: String(i),
    projectGroupId: String(i),
    folderPath: `/home/${i}`
  }))
  const state = { projectGroups, folderWorkspaces, repos: [] }
  for (const home of folderWorkspaces) {
    resolveQualifiedIndexedFolderWorkspace(state, home.id, 'local')
    resolveQualifiedIndexedFolderWorkspace(state, home.id, 'local')
  }
  expect(reads).toBe(20)
})

it('keeps bot and card subscribers stable between unrelated project previews', () => {
  const from = readSidebarCycleOrigin(useAppStore.getState())
  const preview = (worktreeId: string) =>
    act(() => {
      setSidebarKeyboardPreview({ worktreeId, executionHostId: 'local', from })
    })
  const roots = [makeWorktree({ id: 'line', repoId: 'repo', hostId: 'local' })]
  let renders = 0
  renderHook(() => {
    renders++
    return useBotsActiveHome(null, [])
  })
  render(
    <AttachedWorktreeCards roots={roots} lineageChildrenByParentIdentity={new Map()} compactLine />
  )
  preview('project-a')
  renders = 0
  card.mockClear()
  preview('project-b')
  expect([renders, card.mock.calls.length]).toEqual([0, 0])
})
