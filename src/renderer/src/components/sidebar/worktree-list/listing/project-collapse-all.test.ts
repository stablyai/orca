// @vitest-environment happy-dom
import { afterEach, expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeProjectGroup } from '@/components/sidebar/workspace-creation/folder/folder-workspace-composer-submit-fixtures'
import { makeWorktree } from '@/store/slices/worktrees/worktree.test-fixture'
import type { Repo } from '../../../../../../shared/repository/repo-types'
import { getProjectGroupDescendantCollapseKeys } from './project-collapse-all'

afterEach(() => {
  useAppStore.setState(useAppStore.getInitialState(), true)
})

const repo = (id: string, projectGroupId: string, connectionId?: string): Repo => ({
  id,
  path: `/repo/${id}`,
  displayName: id,
  badgeColor: '#000000',
  addedAt: 1,
  projectGroupId,
  connectionId
})

const nested = { ...makeProjectGroup(), id: 'nested', name: 'Nested', parentGroupId: 'group-1' }

it('reaches projects that only a folded host section holds', () => {
  useAppStore.setState({
    groupBy: 'repo',
    visibleWorkspaceHostIds: ['local', 'ssh:target-1'],
    projectGroups: [makeProjectGroup(), nested],
    repos: [repo('local', 'nested'), repo('remote', 'group-1', 'target-1')],
    worktreesByRepo: { local: [makeWorktree({ id: 'local::/repo/local', repoId: 'local' })] }
  })

  expect(
    getProjectGroupDescendantCollapseKeys(new Set(['host:local']), 'project-group:group-1')
  ).toEqual(['project-group:nested', 'project:repo:local'])
})

it('stores no fold for a nested group with nothing under it', () => {
  useAppStore.setState({ groupBy: 'repo', projectGroups: [makeProjectGroup(), nested] })

  expect(getProjectGroupDescendantCollapseKeys(new Set(), 'project-group:group-1')).toEqual([])
})
