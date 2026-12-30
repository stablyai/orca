import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { expect, it } from 'vitest'
import { listFolderWorkspaces } from '../../ipc/worktrees/listing/folder-workspace-catalog'
import { rollbackUnclaimedRegistration } from '../../workspaces/catalog/imported-folder-project-link'
import { Store } from '../../persistence/loading-store/store'
import { closeTestStores, createSqliteTestStore } from '../../persistence/persistence-test-harness'
import { OrcaRuntimeService } from '../orca-runtime'
import { listRuntimeFolderWorkspaces } from '../workspaces/catalog/runtime-worktree-filesystem'
import { addLocalRepoFromPath } from '../../ipc/repos/local-repo-registration'
import { isFolderRepoGitUpgradeCandidate } from '../../ipc/worktrees/listing/lazy-folder-repo-git-upgrade'

it('retains folder ownership through linking and reload', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-folder-link-'))
  try {
    const dataFile = join(path, 'profile', 'data.json')
    const store = createSqliteTestStore(Store, { dataFile })
    const runtime = new OrcaRuntimeService(store)
    const added = await addLocalRepoFromPath(store, path, 'folder')
    if ('error' in added) {
      throw new Error(added.error)
    }
    const [original] = listRuntimeFolderWorkspaces(store, added.repo)
    expect(original.instanceId).toBeTruthy()
    const args = { kind: 'folder', path, hostId: 'local', projectId: 'repo:other-machine' } as const
    const result = await runtime.setupProjectExistingFolder(args)
    // A slower registration attempt must not remove a folder claimed by the winner.
    rollbackUnclaimedRegistration(store, added.repo, { ...args })
    expect(store.getRepo(added.repo.id)?.linkedFolderProjectId).toBe('repo:other-machine')
    expect(result.setup.projectId).toBe(args.projectId)
    expect(result.repo.id).toBe(added.repo.id)
    expect(isFolderRepoGitUpgradeCandidate(result.repo)).toBe(false)
    expect(listRuntimeFolderWorkspaces(store, result.repo)[0]).toMatchObject({
      instanceId: original.instanceId,
      projectId: args.projectId
    })
    await expect(
      runtime.setupProjectExistingFolder({ ...args, projectId: 'repo:third' })
    ).rejects.toThrow(/already linked/)
    await store.flushPendingOrThrowAsync()
    await closeTestStores()
    const reloaded = createSqliteTestStore(Store, { dataFile })
    expect(reloaded.getProjects().map((p) => p.id)).toEqual([args.projectId])
    expect(listFolderWorkspaces(reloaded, reloaded.getRepos()[0])[0]).toMatchObject({
      instanceId: original.instanceId,
      projectId: args.projectId
    })
  } finally {
    await closeTestStores()
    await rm(path, { recursive: true, force: true })
  }
})

it('keeps a source folder bound after a Git conversion and refuses to reassign it', async () => {
  const path = await mkdtemp(join(tmpdir(), 'orca-folder-source-'))
  try {
    const dataFile = join(path, 'profile', 'data.json')
    const store = createSqliteTestStore(Store, { dataFile })
    const runtime = new OrcaRuntimeService(store)
    const added = await addLocalRepoFromPath(store, path, 'folder')
    if ('error' in added) {
      throw new Error(added.error)
    }
    const setupId = added.repo.id
    const projectId = `repo:${setupId}`
    const updates = { path, pinFolderProjectId: projectId }
    await runtime.updateProjectHostSetup({ setupId, hostId: 'local', updates })
    await expect(
      runtime.setupProjectExistingFolder({
        hostId: 'local',
        projectId: 'repo:unrelated',
        kind: 'folder',
        path
      })
    ).rejects.toThrow(/already linked/)
    store.updateRepo(added.repo, { kind: 'git', upstream: { owner: 'org', repo: 'docs' } })
    await store.flushPendingOrThrowAsync()
    await closeTestStores()
    const reloaded = createSqliteTestStore(Store, { dataFile })
    expect(reloaded.getProjects()).toMatchObject([{ id: projectId, kind: 'folder' }])
    expect(reloaded.getProjectHostSetups()).toMatchObject([{ id: setupId, projectId, kind: 'git' }])
    expect(reloaded.getRepos()).toMatchObject([
      { id: setupId, linkedFolderProjectId: projectId, upstream: { owner: 'org', repo: 'docs' } }
    ])
  } finally {
    await closeTestStores()
    await rm(path, { recursive: true, force: true })
  }
})
