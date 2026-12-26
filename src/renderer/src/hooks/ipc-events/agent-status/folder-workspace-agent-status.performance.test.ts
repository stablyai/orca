import { expect, it } from 'vitest'
import { useAppStore } from '@/store'
import { makeFolderWorkspace } from '@/store/folder-workspaces/folder-workspace.test-fixture'
import type { ProjectGroup } from '../../../../../shared/project/groups/project-group-types'
import { folderWorkspaceKey } from '../../../../../shared/workspace/identity/workspace-scope'
import {
  createAgentStatusPaneRoutingIndex,
  resolveWorktreeConnectionFromRoutingIndex
} from './agent-status-pane-routing-index'

const COUNT = 200

function countIdReads<T extends { id: string }>(row: T, reads: { count: number }): T {
  const id = row.id
  return Object.defineProperty({ ...row }, 'id', {
    enumerable: true,
    get: () => {
      reads.count += 1
      return id
    }
  })
}

// #67605: resolving status ownership for every folder workspace reads each catalog row a fixed number of times.
it('resolves every folder workspace status owner in one pass over the folder and group catalogs', () => {
  const folderReads = { count: 0 }
  const groupReads = { count: 0 }
  const state = {
    ...useAppStore.getInitialState(),
    folderWorkspaces: Array.from({ length: COUNT }, (_, i) =>
      countIdReads(
        makeFolderWorkspace({
          id: `folder-${i}`,
          projectGroupId: `group-${i}`,
          executionHostId: i % 2 === 0 ? 'local' : 'ssh:ssh-a'
        }),
        folderReads
      )
    ),
    projectGroups: Array.from({ length: COUNT }, (_, i) =>
      countIdReads<ProjectGroup>(
        {
          id: `group-${i}`,
          name: 'Project',
          parentPath: '/work/platform',
          parentGroupId: null,
          connectionId: null,
          createdFrom: 'folder-scan',
          tabOrder: 0,
          isCollapsed: false,
          color: null,
          createdAt: 0,
          updatedAt: 0
        },
        groupReads
      )
    )
  }
  const index = createAgentStatusPaneRoutingIndex(state)

  const owners = Array.from({ length: COUNT }, (_, i) =>
    resolveWorktreeConnectionFromRoutingIndex(index, folderWorkspaceKey(`folder-${i}`))
  )
  const missing = Array.from({ length: COUNT }, (_, i) =>
    resolveWorktreeConnectionFromRoutingIndex(index, folderWorkspaceKey(`gone-${i}`))
  )

  expect(owners.map((owner) => owner.repoConnectionId)).toEqual(
    Array.from({ length: COUNT }, (_, i) => (i % 2 === 0 ? null : 'ssh-a'))
  )
  expect(owners.every((owner) => owner.worktreeExists && owner.repoConnectionResolved)).toBe(true)
  expect(missing.some((owner) => owner.worktreeExists)).toBe(false)
  expect([folderReads.count, groupReads.count]).toEqual([COUNT, COUNT])
})
