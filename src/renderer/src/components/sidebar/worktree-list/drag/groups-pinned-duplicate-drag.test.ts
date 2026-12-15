import { describe, expect, it } from 'vitest'
import type { HostSectionRow } from '../../../../../../shared/sidebar-list/hosts/host-section-rows'
import { PINNED_GROUP_KEY } from '../../../../../../shared/sidebar-list/sections/group-keys'
import { getWorktreeHostIdentity } from '../../../../../../shared/worktree/host-qualified-identity'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import { getWorktreeDragGroups, getWorktreeDragIndexes } from './groups'
import { getWorktreeDragUnitGroups } from './worktree-drag-units'

const REPO = {
  id: 'repo',
  path: '/repo',
  displayName: 'Repo',
  badgeColor: '#000000',
  addedAt: 1
}
const worktree = makeWorktree({
  id: 'wt-1',
  repoId: REPO.id,
  instanceId: 'wt-1#1',
  displayName: 'wt-1',
  manualOrder: 1
})
const worktreeKey = getWorktreeHostIdentity(worktree)
const repoSectionKey = 'repo:repo'

function duplicatePinnedRows(): HostSectionRow[] {
  return [
    {
      type: 'header',
      key: PINNED_GROUP_KEY,
      count: 1,
      icon: { kind: 'pinned' }
    },
    {
      type: 'item',
      rowKey: 'pinned:wt-1',
      sectionKey: PINNED_GROUP_KEY,
      worktree,
      repo: REPO,
      depth: 0,
      groupDepth: 0,
      isLastLineageChild: true,
      lineageChildCount: 0
    },
    {
      type: 'header',
      key: repoSectionKey,
      count: 1,
      icon: { kind: 'project' },
      repo: REPO
    },
    {
      type: 'item',
      rowKey: 'natural:wt-1',
      sectionKey: repoSectionKey,
      worktree,
      repo: REPO,
      depth: 0,
      groupDepth: 0,
      isLastLineageChild: true,
      lineageChildCount: 0
    }
  ]
}

describe('pinned duplicate drag groups', () => {
  it('keeps pinned-section duplicates in the pinned drag group', () => {
    const rows = duplicatePinnedRows()
    const groups = getWorktreeDragGroups(rows)
    const pinnedGroup = groups.find((group) => group.key === PINNED_GROUP_KEY)
    const repoGroup = groups.find((group) => group.key === repoSectionKey)
    expect(pinnedGroup?.worktreeIds).toEqual([worktreeKey])
    expect(repoGroup?.worktreeIds).toEqual([worktreeKey])
  })

  it('indexes pinned and natural rows under separate drag groups', () => {
    const rows = duplicatePinnedRows()
    const { groupKeyByRowKey } = getWorktreeDragIndexes(rows)
    expect(groupKeyByRowKey.get('pinned:wt-1')).toBe(PINNED_GROUP_KEY)
    expect(groupKeyByRowKey.get('natural:wt-1')).toBe(repoSectionKey)
  })

  it('builds drag units for pinned-section duplicates', () => {
    const rows = duplicatePinnedRows()
    const unitGroups = getWorktreeDragUnitGroups(rows)
    expect(unitGroups.find((group) => group.key === PINNED_GROUP_KEY)?.worktreeIds).toEqual([
      worktreeKey
    ])
  })
})