import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getRuntimeFolderWorkspaceInstanceId } from './runtime-folder-workspace'
import { getRepoMainWorktreeId } from '../../../../shared/worktree/id'
import { worktreeWorkspaceKey } from '../../../../shared/workspace/identity/workspace-scope'
import { toWorkspaceLineageRow } from '../../../../shared/worktree/lineage/worktree-lineage-workspace-row'
import type { WorktreeLineage } from '../../../../shared/worktree/lineage-types'

it('reads only the named local project while another project has no catalog yet', async () => {
  const project: Repo = {
    id: 'sample',
    kind: 'folder',
    path: '/sample',
    displayName: 'Sample',
    addedAt: 1,
    badgeColor: '#000'
  }
  const unrelated = { ...project, id: 'unrelated', path: '/unrelated' }
  const remote: Repo = { ...project, id: 'remote', executionHostId: 'ssh:fictional' }
  const repos = [project, unrelated, remote]
  const instance = '88888888-0000-4000-8000-000000000001'
  const projectId = getRepoMainWorktreeId(project)
  const workspaceId = getRuntimeFolderWorkspaceInstanceId(project, instance)
  const meta = new Map([
    [projectId, mergeWorktreeMetaForWrite(undefined, { instanceId: 'main', hostId: 'local' })],
    [workspaceId, mergeWorktreeMetaForWrite(undefined, { instanceId: instance, hostId: 'local' })]
  ])
  // The uninitialized folder would need to stamp its root. The read-only fixture refuses writes.
  const runtime = new OrcaRuntimeService(
    partialRuntimeStore({
      getRepos: () => repos,
      getRepo: (id) => repos.find((repo) => repo.id === id),
      getAllWorktreeMeta: () => Object.fromEntries(meta),
      getWorktreeMeta: (id) => meta.get(id),
      getWorktreeMetaForHost: (id) => meta.get(id)
    })
  )
  const rows = await runtime.parts.catalog.listLocalProjectWorktrees(project.id)
  expect(rows.map((row) => row.instanceId).sort()).toEqual([instance, 'main'])
  expect(await runtime.parts.catalog.listLocalProjectWorktrees(remote.id)).toEqual([])
})

it.each(['worktree', 'workspace'] as const)(
  'checks both incarnations of a saved %s parent',
  async (kind) => {
    const repo: Repo = {
      id: 'notes',
      kind: 'folder',
      path: '/notes',
      displayName: 'Notes',
      addedAt: 1,
      badgeColor: '#000'
    }
    const childId = getRuntimeFolderWorkspaceInstanceId(repo, 'child')
    const parentId = getRuntimeFolderWorkspaceInstanceId(repo, 'parent')
    const meta = new Map(
      [
        [getRepoMainWorktreeId(repo), 'main'],
        [childId, 'child'],
        [parentId, 'parent']
      ].map(
        ([id, instanceId]) =>
          [id, mergeWorktreeMetaForWrite(undefined, { instanceId, hostId: 'local' })] as const
      )
    )
    const edge: WorktreeLineage = {
      worktreeId: childId,
      worktreeInstanceId: 'child',
      parentWorktreeId: parentId,
      parentWorktreeInstanceId: 'parent',
      origin: 'manual',
      capture: { source: 'manual-action', confidence: 'explicit' },
      createdAt: 1
    }
    const workspaceEdge = toWorkspaceLineageRow(edge)
    const legacy = kind === 'worktree' ? { [childId]: edge } : {}
    const runtime = new OrcaRuntimeService(
      partialRuntimeStore({
        getRepos: () => [repo],
        getAllWorktreeMeta: () => Object.fromEntries(meta),
        getWorktreeMeta: (id) => meta.get(id),
        getWorktreeMetaForHost: (id) => meta.get(id),
        getAllWorktreeLineage: () => legacy,
        getWorktreeLineage: (id) => legacy[id],
        getWorkspaceLineage: (key) =>
          kind === 'workspace' && key === worktreeWorkspaceKey(childId) ? workspaceEdge : undefined
      })
    )
    const roots = async () =>
      (await runtime.parts.catalog.listLocalProjectWorktrees(repo.id)).map((row) => row.id)
    expect(await roots()).not.toContain(childId)
    meta.delete(parentId)
    expect(await roots()).toContain(childId)
    meta.set(
      parentId,
      mergeWorktreeMetaForWrite(undefined, { instanceId: 'replacement', hostId: 'local' })
    )
    expect(await roots()).toContain(childId)
  }
)
