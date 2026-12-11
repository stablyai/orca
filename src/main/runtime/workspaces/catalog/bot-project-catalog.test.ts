import { expect, it } from 'vitest'
import { OrcaRuntimeService } from '../../orca-runtime'
import { partialRuntimeStore } from '../../construction/test-context/runtime-store-partial-fixture'
import { mergeWorktreeMetaForWrite } from '../../../persistence/loading-store/worktree-metadata/worktree-meta-write-normalization'
import type { Repo } from '../../../../shared/repository/repo-types'
import { getRuntimeFolderWorkspaceInstanceId } from './runtime-folder-workspace'
import { getRepoMainWorktreeId } from '../../../../shared/worktree/id'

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
  const rows = await runtime.listLocalProjectWorktrees(project.id)
  expect(rows.map((row) => row.instanceId).sort()).toEqual([instance, 'main'])
  expect(await runtime.listLocalProjectWorktrees(remote.id)).toEqual([])
})
